import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { createHash } from "node:crypto";
import { Context, Effect, Layer, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { json, packageDir, serve, type Server } from "../support/apps-next.ts";

const MiB = 1024 * 1024;
// external: local workerd does not enforce the 128 MB isolate limit, so this measures the process's peak
// memory instead. Streaming grows it by a fixed amount plus garbage not yet collected (79 MiB at 100 MiB,
// 110 MiB at 300 MiB); holding the file grows it by several copies (348 MiB, 979 MiB).
const SIZE = 200 * MiB;

class Uploads extends Context.Service<Uploads, Server>()("e2e/apps-next/Uploads") {
  static readonly layer = Layer.effect(Uploads, serve(`${packageDir}/testing/uploads`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

const pattern = (size: number) => {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  let x = 2_463_534_242;
  for (let i = 0; i < size; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    bytes[i] = x & 0xff;
  }
  return bytes;
};

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const upload = (origin: string, name: string, bytes: Uint8Array<ArrayBuffer>) =>
  Effect.gen(function* () {
    const form = new FormData();
    form.append("file", new Blob([bytes]), name);
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`${origin}/upload`).pipe(HttpClientRequest.bodyFormData(form)),
    );
    expect(response.status).toBe(200);
    return (yield* response.json) as { readonly name: string; readonly size: number };
  });

const download = (origin: string, path: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${origin}${path}`);
    expect(response.status).toBe(200);
    const chunks = yield* Stream.runCollect(response.stream);
    const out = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return { bytes: out, headers: response.headers };
  });

layer(Uploads.layer, { excludeTestServices: true, timeout: "240 seconds" })(
  "uploads and downloads",
  (it) => {
    it.effect(
      "a 200 MiB upload through Effect's multipart parser and its download through HttpServerResponse.file stream, byte for byte, without the file in memory",
      () =>
        Effect.gen(function* () {
          const uploads = yield* Uploads;
          const described = (yield* json(`${uploads.origin}/__host/describe`)) as {
            value: { http: { firstResponseMs: number | null } };
          };
          expect(described.value.http).toEqual({ firstResponseMs: 300_000 });
          yield* json(`${uploads.origin}/__host/migrate`);
          const small = pattern(3 * MiB + 17);
          yield* upload(uploads.origin, "warm.bin", small);
          expect((yield* download(uploads.origin, "/files/warm.bin")).bytes).toEqual(small);

          const bytes = pattern(SIZE);
          const expected = digest(bytes);

          const before = yield* uploads.memory.resetPeak;
          const stored = yield* upload(uploads.origin, "big.bin", bytes);
          const afterUpload = yield* uploads.memory.peak;
          expect(stored).toEqual({ name: "big.bin", size: SIZE });

          yield* uploads.memory.resetPeak;
          const fetched = yield* download(uploads.origin, "/files/big.bin");
          const afterDownload = yield* uploads.memory.peak;
          expect(fetched.bytes.length).toBe(SIZE);
          expect(digest(fetched.bytes)).toBe(expected);
          expect(fetched.headers["content-length"]).toBe(String(SIZE));

          yield* uploads.memory.resetPeak;
          const buffered = yield* download(uploads.origin, "/buffered/big.bin");
          const afterBuffered = yield* uploads.memory.peak;
          expect(digest(buffered.bytes)).toBe(expected);

          const grew = (peak: number) => Math.round((peak - before) / MiB);
          yield* Effect.log(
            JSON.stringify({
              baselineMiB: Math.round(before / MiB),
              uploadGrewMiB: grew(afterUpload),
              downloadGrewMiB: grew(afterDownload),
              bufferedGrewMiB: grew(afterBuffered),
            }),
          );
          const size = SIZE / MiB;
          expect(grew(afterBuffered)).toBeGreaterThan(size * 1.5);
          expect(grew(afterUpload)).toBeLessThan(size * 0.75);
          expect(grew(afterDownload)).toBeLessThan(size * 0.75);
        }),
    );

    it.effect(
      "a JSON route's answer of 4 MiB streams through as the app sends it: its first part arrives before the app has written the rest, its bytes are unchanged and it carries no failure header",
      () =>
        Effect.gen(function* () {
          const uploads = yield* Uploads;
          const client = yield* HttpClient.HttpClient;
          const response = yield* client.get(`${uploads.origin}/slow.json`);
          expect(response.status).toBe(200);
          const arrivals: Array<{ readonly at: number; readonly chunk: Uint8Array }> = [];
          yield* Stream.runForEach(response.stream, (chunk) =>
            Effect.sync(() => arrivals.push({ at: Date.now(), chunk })),
          );
          const size = arrivals.reduce((n, { chunk }) => n + chunk.length, 0);
          const whole = new Uint8Array(size);
          let at = 0;
          for (const { chunk } of arrivals) {
            whole.set(chunk, at);
            at += chunk.length;
          }
          const item = JSON.stringify({ text: "x".repeat(1_000) });
          const expected = `{"items":[${Array.from({ length: 4_001 }, () => item).join(",")}]}`;
          const first = arrivals[0]?.at ?? 0;
          const last = arrivals.at(-1)?.at ?? 0;
          yield* Effect.log(
            JSON.stringify({ bytes: size, chunks: arrivals.length, spreadMs: last - first }),
          );
          expect(size).toBeGreaterThan(3.5 * MiB);
          expect(new TextDecoder().decode(whole) === expected, "the bytes the app wrote").toBe(
            true,
          );
          expect(
            last - first,
            "the first part arrived while the app slept 3 s before writing the rest",
          ).toBeGreaterThanOrEqual(2_500);
          expect(response.headers["x-executor-app-failure"]).toBeUndefined();
        }),
    );
  },
);

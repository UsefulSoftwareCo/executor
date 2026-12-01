import { Effect } from "effect";
import * as http from "node:http";
import * as https from "node:https";

export interface RawStream {
  readonly status: number | null;
  readonly httpVersion: string | null;
  readonly transferEncoding: string | null;
  readonly contentLength: string | null;
  readonly how: "end" | "aborted" | "error" | "request failed";
  readonly complete: boolean;
  readonly error: string | null;
  readonly bytes: number;
  readonly dataLines: number;
  readonly done: boolean;
  readonly lines: ReadonlyArray<{ readonly at: number; readonly text: string }>;
  readonly startedAt: number;
  readonly endedAt: number;
}

export const rawStream = (
  url: string,
  body: string,
  headers: Record<string, string> = {},
  onFirstData: () => void = () => {},
) =>
  Effect.callback<RawStream>((resume) => {
    const target = new URL(url);
    const client = target.protocol === "https:" ? https : http;
    const startedAt = Date.now();
    let settled = false;
    let bytes = 0;
    let dataLines = 0;
    let done = false;
    let tail = "";
    const lines: Array<{ readonly at: number; readonly text: string }> = [];
    const settle = (result: Omit<RawStream, "startedAt" | "endedAt" | "lines">) => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed({ ...result, lines, startedAt, endedAt: Date.now() }));
    };
    const request = client.request(
      target,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
          ...headers,
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          const complete = (tail + chunk.toString("utf8")).split("\n");
          tail = complete.pop() ?? "";
          const at = Date.now();
          for (const line of complete) {
            if (line.trim() !== "") lines.push({ at, text: line });
            if (line.startsWith("data: {")) {
              dataLines += 1;
              if (dataLines === 1) onFirstData();
            }
            if (line.trim() === "data: [DONE]") done = true;
          }
        });
        const finish = (how: "end" | "aborted" | "error", error: unknown = null) =>
          settle({
            status: response.statusCode ?? null,
            httpVersion: response.httpVersion,
            transferEncoding: response.headers["transfer-encoding"] ?? null,
            contentLength: response.headers["content-length"] ?? null,
            how,
            complete: response.complete,
            error: error === null ? null : String(error),
            bytes,
            dataLines,
            done,
          });
        response.on("end", () => finish("end"));
        response.on("aborted", () => finish("aborted"));
        response.on("error", (error) => finish("error", error));
        response.on("close", () => finish(response.complete ? "end" : "aborted"));
      },
    );
    request.on("error", (error) =>
      settle({
        status: null,
        httpVersion: null,
        transferEncoding: null,
        contentLength: null,
        how: "request failed",
        complete: false,
        error: String(error),
        bytes,
        dataLines,
        done,
      }),
    );
    request.end(body);
    return Effect.sync(() => request.destroy());
  });

export interface RawUpload {
  readonly sentBytes: number;
  readonly expectedFnv1a: string;
  readonly status: number | null;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly body: string;
  readonly error: string | null;
  readonly ms: number;
}

const mebibyte = 1024 * 1024;

export const rawUpload = (url: string, size: number, headers: Record<string, string> = {}) =>
  Effect.callback<RawUpload>((resume) => {
    const target = new URL(url);
    const client = target.protocol === "https:" ? https : http;
    const startedAt = Date.now();
    const block = new Uint8Array(mebibyte).map((_, index) => (index * 7) % 251);
    let hash = 2166136261;
    let sent = 0;
    let settled = false;
    const settle = (result: Omit<RawUpload, "sentBytes" | "expectedFnv1a" | "ms">) => {
      if (settled) return;
      settled = true;
      resume(
        Effect.succeed({
          ...result,
          sentBytes: sent,
          expectedFnv1a: hash.toString(16).padStart(8, "0"),
          ms: Date.now() - startedAt,
        }),
      );
    };
    const request = client.request(
      target,
      {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(size),
          ...headers,
        },
      },
      (response) => {
        const parts: Array<Buffer> = [];
        response.on("data", (chunk: Buffer) => {
          if (parts.reduce((total, part) => total + part.length, 0) < 4_096) parts.push(chunk);
        });
        const finish = (error: unknown = null) =>
          settle({
            status: response.statusCode ?? null,
            headers: response.headers,
            body: Buffer.concat(parts).toString("utf8").slice(0, 2_000),
            error: error === null ? null : String(error),
          });
        response.on("end", () => finish());
        response.on("error", (error) => finish(error));
        response.on("close", () => finish());
      },
    );
    request.on("error", (error) =>
      settle({ status: null, headers: {}, body: "", error: String(error) }),
    );
    const pump = () => {
      while (sent < size) {
        const length = Math.min(mebibyte, size - sent);
        const piece = length === mebibyte ? block : block.subarray(0, length);
        for (const byte of piece) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
        sent += length;
        if (!request.write(piece)) {
          request.once("drain", pump);
          return;
        }
      }
      request.end();
    };
    pump();
    return Effect.sync(() => request.destroy());
  });

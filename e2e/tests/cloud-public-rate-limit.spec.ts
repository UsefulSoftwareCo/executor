import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const probe = (module: string, host: string) => `import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { memoryPublicRateLimit } from ${JSON.stringify(host)};
import { cloudPublicRateLimit, withCallerAddress } from ${JSON.stringify(module)};

const counting = (limit) => {
  const used = new Map();
  return {
    limit: async ({ key }) => {
      const count = used.get(key) ?? 0;
      if (count >= limit) return { success: false };
      used.set(key, count + 1);
      return { success: true };
    },
  };
};
const objects = new Map();
const admitWrite = (app, address) => {
  const object = objects.get(app) ?? memoryPublicRateLimit();
  objects.set(app, object);
  return Effect.runPromise(object.admit({ app, address, method: "POST" }));
};
const limit = cloudPublicRateLimit({ PUBLIC_REQUESTS: counting(60) }, admitWrite);
const admit = (address, method) =>
  Effect.runPromise(limit.admit({ app: "app_one", address, method }));
const aWrites = [];
for (let index = 0; index < 11; index++) aWrites.push(await admit("203.0.113.7", "POST"));
const bWrite = await admit("198.51.100.9", "POST");
const aRead = await admit("203.0.113.7", "GET");
const otherApp = await Effect.runPromise(
  limit.admit({ app: "app_two", address: "203.0.113.7", method: "POST" }),
);
const addressOf = (headers) =>
  Effect.runPromise(
    withCallerAddress(
      Effect.map(Effect.service(HttpServerRequest.HttpServerRequest), (request) => request.remoteAddress._tag === "Some" ? request.remoteAddress.value : null),
    ).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request("https://app.example/hook", { method: "POST", headers })),
      ),
    ),
  );
console.log(
  JSON.stringify({
    aWrites,
    bWrite,
    aRead,
    otherApp,
    fromEdge: await addressOf({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.9" }),
    forgedOnly: await addressOf({ "x-forwarded-for": "198.51.100.9", "x-real-ip": "198.51.100.10" }),
  }),
);
`;

const Admission = Schema.Union([
  Schema.Struct({ admitted: Schema.Literal(true) }),
  Schema.Struct({ admitted: Schema.Literal(false), retryAfterSeconds: Schema.Number }),
]);
const Results = Schema.Struct({
  aWrites: Schema.Array(Admission),
  bWrite: Admission,
  aRead: Admission,
  otherApp: Admission,
  fromEdge: Schema.NullOr(Schema.String),
  forgedOnly: Schema.NullOr(Schema.String),
});

it.live(
  "Cloud's public-path limit counts each caller address of each app on its own, writes exactly in the app's own object, and takes the address only from Cloudflare's edge header, never from one a client can send",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({
        prefix: "executor-public-rate-limit-",
      });
      const file = path.join(directory, "probe.ts");
      yield* fs.writeFileString(
        file,
        probe(
          path.resolve("apps/hosted/cloud/src/infrastructure/cloud-public-rate-limit.ts"),
          path.resolve("packages/apps-host/src/portable.ts"),
        ),
      );
      const child = yield* processes.spawn(
        ChildProcess.make("bun", [file], { cwd: path.resolve("apps/hosted/cloud") }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect(code, stderr).toBe(0);
      const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Results))(stdout.trim());
      expect(seen.aWrites.slice(0, 10).every((admission) => admission.admitted)).toBe(true);
      expect(seen.aWrites[10]?.admitted, "A's eleventh write in the minute is refused").toBe(false);
      expect(
        seen.aWrites[10]?.admitted === false ? seen.aWrites[10].retryAfterSeconds : 0,
        "the refusal says when to try again",
      ).toBeGreaterThanOrEqual(1);
      expect(seen.bWrite, "another address of the same app is still admitted").toEqual({
        admitted: true,
      });
      expect(seen.aRead, "A's reads have their own, larger count").toEqual({ admitted: true });
      expect(seen.otherApp, "the same address at another app has its own count").toEqual({
        admitted: true,
      });
      expect(seen.fromEdge, "the edge's address, not the forwarded one").toBe("203.0.113.7");
      expect(seen.forgedOnly, "headers a client can send give no address").toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);

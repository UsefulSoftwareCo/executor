import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const probe = (module: string) => `import { plugin } from "bun";

let controlAnswers = 500;
globalThis.__controlCalls = 0;
plugin({
  name: "cloudflare-workers-stand-in",
  setup(build) {
    build.module("cloudflare:workers", () => ({
      exports: {
        env: {
          APPS_CONTROL: {
            fetch: async () => {
              globalThis.__controlCalls += 1;
              return new Response(JSON.stringify({ format: "apps-host" }), { status: controlAnswers });
            },
          },
        },
      },
      loader: "object",
    }));
  },
});

const { Effect } = await import("effect");
const { HttpServerRequest, HttpServerResponse } = await import("effect/http");
const { servedRequest } = await import(${JSON.stringify(module)});

const served = (host) =>
  Effect.runPromise(
    servedRequest(Effect.succeed(HttpServerResponse.text("today's router answered", { status: 404 }))).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request("https://" + host + "/", { headers: { host } })),
      ),
      Effect.map((response) => ({ status: response.status, headers: response.headers, body: response.body })),
      Effect.scoped,
    ),
  );
const failing = await served("notes.acme.apps.example");
console.log(JSON.stringify({ failing: { status: failing.status, retryAfter: failing.headers["retry-after"] ?? null, body: JSON.stringify(failing.body).slice(0, 200) }, calls: globalThis.__controlCalls }));
`;

const Results = Schema.Struct({
  failing: Schema.Struct({
    status: Schema.Number,
    retryAfter: Schema.NullOr(Schema.String),
    body: Schema.String,
  }),
  calls: Schema.Number,
});

it.live(
  "when Cloud cannot tell which format an app's address serves, the address answers that it is unavailable for now instead of passing the request to today's router",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: path.resolve("apps/hosted/cloud"),
        prefix: ".format-lookup-probe-",
      });
      const file = path.join(directory, "probe.ts");
      yield* fs.writeFileString(
        file,
        probe(path.resolve("apps/hosted/cloud/src/infrastructure/served-request-apps.ts")),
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
      const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Results))(
        stdout.trim().split("\n").at(-1) ?? "",
      );
      expect(seen.calls, "the address's format was asked for").toBeGreaterThan(0);
      expect(seen.failing.body, "today's router was not given the request").not.toContain(
        "today's router answered",
      );
      expect(seen.failing.status).toBe(503);
      expect(seen.failing.retryAfter).not.toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);

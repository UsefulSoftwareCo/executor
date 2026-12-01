import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const probe = (module: string) => `import { plugin } from "bun";

plugin({
  name: "cloudflare-workers-stand-in",
  setup(build) {
    build.module("cloudflare:workers", () => ({
      exports: {
        WorkerEntrypoint: class {
          constructor(ctx, env) {
            this.ctx = ctx;
            this.env = env;
          }
        },
      },
      loader: "object",
    }));
  },
});

const logged = [];
const write = (...parts) => logged.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "));
console.error = write;
console.warn = write;
console.log = write;
console.info = write;

const { AppsHostControl } = await import(${JSON.stringify(module)});
const failing = async () => {
  throw new Error("R2 read failed for builds/bld_probe.json");
};
const store = { get: failing, head: failing, put: failing, delete: failing, list: failing };
const control = new AppsHostControl({}, { STORE: store, FILES: store, ASSETS: { fetch: failing } });
const response = await control.fetch(new Request("https://control.internal/builds/bld_probe"));
process.stdout.write(JSON.stringify({ status: response.status, logged }) + "\\n");
`;

const Results = Schema.Struct({ status: Schema.Number, logged: Schema.Array(Schema.String) });

it.live(
  "when the app host's control fails a request, its answer stays a plain 500 and the failure's cause is recorded",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: path.resolve("apps/hosted/cloud"),
        prefix: ".control-cause-probe-",
      });
      const file = path.join(directory, "probe.ts");
      yield* fs.writeFileString(
        file,
        probe(path.resolve("apps/hosted/cloud/src/apps-capabilities.ts")),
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
      expect(seen.status).toBe(500);
      const recorded = seen.logged.join("\n");
      expect(recorded, "the failure is recorded").toContain("Apps host control request failed");
      expect(recorded, "with what failed").toContain("R2 read failed");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);

import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const probe = (module: string) => `import { Effect, Option } from "effect";
import { r2VendorStore } from ${JSON.stringify(module)};

const objects = new Map();
const bucket = {
  get: async (key) => {
    const found = objects.get(key);
    if (found === undefined) return null;
    return {
      key,
      uploaded: new Date(0),
      customMetadata: found.customMetadata,
      text: async () => found.body,
      arrayBuffer: async () => new TextEncoder().encode(found.body).buffer,
    };
  },
  head: async (key) => {
    const found = objects.get(key);
    return found === undefined
      ? null
      : { key, uploaded: new Date(0), customMetadata: found.customMetadata };
  },
  put: async (key, value, options) => {
    objects.set(key, { body: String(value), customMetadata: options?.customMetadata });
  },
  delete: async () => {},
  list: async () => ({ objects: [], delimitedPrefixes: [], truncated: false }),
};
const store = r2VendorStore(bucket, "platform");
const settle = (effect) =>
  Effect.runPromise(
    effect.pipe(
      Effect.map((value) => ({ ok: true, value: Option.isOption(value) ? Option.getOrNull(value) : value })),
      Effect.catchCause((cause) => Effect.succeed({ ok: false, error: String(cause).slice(0, 300) })),
    ),
  );
const set = JSON.stringify({ "node_modules/effect/index.js": "export const x = 1;" });
await Effect.runPromise(store.put("set-one", set));
const intact = await settle(store.get("set-one"));
const intactHas = await settle(store.has("set-one"));
const key = [...objects.keys()][0];
objects.get(key).body = set.replace("x = 1", "x = 2");
const damaged = await settle(store.get("set-one"));
const damagedHas = await settle(store.has("set-one"));
objects.set("vendor/platform/no-digest.json", { body: set, customMetadata: undefined });
const unsigned = await settle(store.get("no-digest"));
console.log(JSON.stringify({ intact, intactHas, damaged, damagedHas, unsigned }));
`;

const Settled = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
]);
const Results = Schema.Struct({
  intact: Settled,
  intactHas: Settled,
  damaged: Settled,
  damagedHas: Settled,
  unsigned: Settled,
});

it.live(
  "a vendor set kept in R2 is read only when its contents match the digest stored with it, so a damaged or unsigned copy is refused by name instead of starting apps",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-vendor-digest-" });
      const file = path.join(directory, "probe.ts");
      yield* fs.writeFileString(file, probe(path.resolve("packages/apps-host/src/stores/r2.ts")));
      const child = yield* processes.spawn(
        ChildProcess.make("bun", [file], { cwd: path.resolve("packages/apps-host") }),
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
      expect(seen.intact, "an intact set reads back").toMatchObject({ ok: true });
      expect(JSON.stringify(seen.intact)).toContain("x = 1");
      expect(seen.intactHas).toEqual({ ok: true, value: true });
      expect(seen.damaged.ok, "a damaged copy is refused").toBe(false);
      expect(JSON.stringify(seen.damaged)).toContain("set-one");
      expect(JSON.stringify(seen.damaged)).not.toContain("x = 2");
      expect(seen.damagedHas.ok, "build selection does not take a damaged copy").toBe(false);
      expect(seen.unsigned.ok, "a copy without a digest is refused").toBe(false);
      expect(JSON.stringify(seen.unsigned)).toContain("no-digest");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);

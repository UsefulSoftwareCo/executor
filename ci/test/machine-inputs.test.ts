import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Schema } from "effect";
import { machineInputKeys, machineInputOutcome } from "../src/implementation/machine-inputs.ts";
import declarations from "./machine-inputs.verifies.ts";

const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));

const files = {
  "package.json": "browser",
  "packages/telemetry/collector/rust-toolchain.toml": "toolchain",
  "packages/telemetry/collector/src/main.rs": "collector",
  "packages/telemetry/scripts/build-collector.ts": "collector",
  "apps/hosted/self-host/workerd.json": "workerd",
  "apps/local/desktop/package.json": "electron",
  "apps/hosted/self-host/native/main.go": "images",
  "apps/hosted/self-host/scripts/package-system.sh": "images",
  "apps/hosted/self-host/src/server.ts": "none",
  "journeys/test/a.journey.ts": "none",
} as const;
type File = keyof typeof files;
const Change = Schema.Literals(["nothing", ...(Object.keys(files) as Array<File>)]);

const contentOf = (file: File, bytes: string, changed: boolean) => {
  const suffix = changed ? "-moved" : "";
  if (file === "package.json")
    return JSON.stringify({ devDependencies: { playwright: `1.63.0${suffix}` } });
  if (file === "apps/local/desktop/package.json")
    return JSON.stringify({ devDependencies: { electron: `44.4.2${suffix}` } });
  if (file === "packages/telemetry/collector/rust-toolchain.toml")
    return `[toolchain]\nchannel = "1.100.0${suffix}"\n`;
  return `${bytes}${suffix}`;
};

const writeCheckout = (root: string, dockerfile: string, bytes: string, change: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const file of Object.keys(files) as Array<File>) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* fs.writeFileString(path.join(root, file), contentOf(file, bytes, change === file));
    }
    yield* fs.writeFileString(path.join(root, "apps/hosted/self-host/Dockerfile"), dockerfile);
  });

tests(declarations, {
  "keys-follow-pins-not-checkouts": property(
    {
      bytes: Schema.Array(Byte).check(Schema.isBetweenLength(0, 16)),
      change: Change,
      depth: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
    },
    ({ bytes, change, depth }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dockerfile = yield* fs.readFileString(
            yield* path.fromFileUrl(
              new URL("../../apps/hosted/self-host/Dockerfile", import.meta.url),
            ),
          );
          const text = bytes.map((byte) => byte.toString(16)).join("");
          const one = yield* fs.makeTempDirectoryScoped({ prefix: "inputs-after-" });
          const other = path.join(
            yield* fs.makeTempDirectoryScoped({ prefix: "inputs-before-" }),
            ...Array.from({ length: depth }, (_, index) => `journeys-base-build-${index}`),
            "checkout",
          );
          yield* writeCheckout(one, dockerfile, text, "nothing");
          yield* writeCheckout(other, dockerfile, text, change);
          const was = machineInputKeys(one);
          const is = machineInputKeys(other);
          const moved = change === "nothing" ? "none" : files[change];
          const expected = new Set<string>(
            moved === "none" ? [] : moved === "toolchain" ? ["toolchain", "collector"] : [moved],
          );
          if (moved === "collector" || moved === "toolchain") expected.add("images");
          for (const name of Object.keys(was) as Array<keyof typeof was>)
            expect([name, was[name] !== is[name]]).toEqual([name, expected.has(name)]);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { runs: 40 },
  ),
  "the-record-says-what-was-saved": property(
    {
      found: Schema.Boolean,
      made: Schema.Literals(["", "made", "failed"]),
      saved: Schema.Literals(["", "success", "failure", "skipped"]),
    },
    ({ found, made, saved }) =>
      Effect.sync(() => {
        const outcome = machineInputOutcome({ found, made, saved });
        const savedNow = !found && made === "made" && saved === "success";
        expect(outcome === "already saved" || outcome === "saved by this job").toBe(
          found || savedNow,
        );
        expect(outcome === "saved by this job").toBe(savedNow);
      }),
    { runs: 24 },
  ),
});

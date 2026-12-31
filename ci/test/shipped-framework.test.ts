import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import { createRequire } from "node:module";
import { stageFramework } from "../src/implementation/recipes/runtime.ts";
import declarations from "./shipped-framework.verifies.ts";

tests(declarations, {
  "the-release-holds-its-own-framework": property(
    { version: Schema.NonEmptyString },
    ({ version }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const framework = yield* fs.makeTempDirectoryScoped();
        const stage = yield* fs.makeTempDirectoryScoped();
        const runtime = JSON.stringify({ protocol: 1, version, server: {}, browser: {} });
        yield* fs.writeFileString(path.join(framework, "runtime.json"), runtime);
        yield* fs.writeFileString(path.join(framework, "framework-reference.json"), "{}");
        yield* fs.writeFileString(
          path.join(framework, "package.json"),
          JSON.stringify({
            name: "apps",
            version,
            exports: {
              "./runtime.json": "./runtime.json",
              "./framework-reference.json": "./framework-reference.json",
            },
            files: ["js", "types", "runtime.json", "framework-reference.json"],
          }),
        );
        expect(yield* stageFramework(framework, stage)).toBe(version);
        expect(yield* fs.exists(path.join(stage, "node_modules/apps/runtime.json"))).toBe(true);
        const shipped = createRequire(path.join(stage, "cli.mjs")).resolve("apps/runtime.json");
        expect(yield* fs.readFileString(shipped)).toBe(runtime);
        const directory = path.dirname(shipped);
        const manifest = JSON.parse(yield* fs.readFileString(path.join(directory, "package.json")));
        expect(manifest.version).toBe(version);
        expect(manifest.files).toContain("runtime.json");
        for (const file of manifest.files)
          expect(yield* fs.exists(path.join(directory, file))).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
});

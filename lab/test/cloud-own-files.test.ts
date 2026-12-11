import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import { NodeServices } from "@effect/platform-node";
import { localArtifactsArguments } from "../src/implementation/cloud.ts";
import declarations from "./cloud-own-files.verifies.ts";

tests(declarations, {
  "vendored-files-come-from-lab": property(
    {
      checkout: Schema.Literals([
        "/home/runner/_work/_temp/gate/journeys-base-build/checkout",
        "/tmp/product",
        ".",
        "/home/runner/_work/executor-next/executor-next",
      ]),
      directory: Schema.Literals(["/tmp/cloud/local-artifacts", "local-artifacts"]),
    },
    ({ checkout, directory }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const [flag, archive, into, target] = localArtifactsArguments({ checkout, directory });
        expect([flag, into, target]).toEqual(["-xzf", "-C", directory]);
        const lab = path.resolve(import.meta.dirname, "..");
        expect(path.relative(lab, archive).startsWith("..")).toBe(false);
        expect(path.isAbsolute(archive)).toBe(true);
        expect(yield* fs.exists(archive)).toBe(true);
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 8 },
  ),
});

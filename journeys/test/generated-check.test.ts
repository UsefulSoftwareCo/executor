import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import { staleOutputs, type GeneratedOutput } from "../src/implementation/generated.ts";
import declarations from "./generated-check.verifies.ts";

const files = ["surface/features.md", "surface/journeys.md", "journeys/src/generated/behaviors.ts"];

tests(declarations, {
  "refuses-a-stale-or-missing-output": property(
    {
      lines: Schema.Array(
        Schema.Literals(["# Features", "- apps.browse-apps", "", "export const ids = [];"]),
      ).check(Schema.isBetweenLength(1, 6)),
      changed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: files.length - 1 })),
      how: Schema.Literals(["edited", "missing", "trailing-newline"]),
    },
    ({ lines, changed, how }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const outputs: ReadonlyArray<GeneratedOutput> = files.map((file) => ({
          file,
          content: `${lines.join("\n")}\n${file}\n`,
        }));
        for (const output of outputs) {
          yield* fs.makeDirectory(path.dirname(path.join(root, output.file)), { recursive: true });
          yield* fs.writeFileString(path.join(root, output.file), output.content);
        }
        expect(yield* staleOutputs(root, outputs)).toEqual([]);

        const target = outputs[changed] ?? outputs[0];
        if (target === undefined) throw new Error("no outputs");
        const at = path.join(root, target.file);
        if (how === "missing") yield* fs.remove(at);
        else
          yield* fs.writeFileString(
            at,
            how === "edited" ? `${target.content}- by hand\n` : target.content.slice(0, -1),
          );
        expect(yield* staleOutputs(root, outputs)).toEqual([
          how === "missing"
            ? `${target.file} is missing. Run \`bun run features\` to generate it.`
            : `${target.file} is stale. Run \`bun run features\` to regenerate it.`,
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 30 },
  ),
});

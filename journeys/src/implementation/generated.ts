import { Effect, FileSystem, Path } from "effect";

export type GeneratedOutput = { readonly file: string; readonly content: string };

export const staleOutputs = (root: string, outputs: ReadonlyArray<GeneratedOutput>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const problems: Array<string> = [];
    for (const output of outputs) {
      const target = path.join(root, output.file);
      if (!(yield* fs.exists(target))) {
        problems.push(`${output.file} is missing. Run \`bun run features\` to generate it.`);
        continue;
      }
      if ((yield* fs.readFileString(target)) !== output.content)
        problems.push(`${output.file} is stale. Run \`bun run features\` to regenerate it.`);
    }
    return problems;
  });

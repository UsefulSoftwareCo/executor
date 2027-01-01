import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import {
  engineModule,
  readAtStart,
  serverModule,
  standaloneEntry,
  startProblem,
} from "../src/implementation/cli-start.ts";
import declarations from "./cli-start.verifies.ts";

const ownSource = /^(?:@executor-js\/(?!local-web\/)|apps$|apps\/|fumadb-effect)/u;
const onDemand = [serverModule, engineModule];

const releasedChunks = Effect.promise(async () => {
  const { metafile } = await build({
    absWorkingDir: fileURLToPath(new URL("../..", import.meta.url)),
    entryPoints: [standaloneEntry],
    outdir: "unwritten",
    write: false,
    metafile: true,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    logLevel: "error",
    plugins: [
      {
        name: "installed-and-built-packages-stay-outside",
        setup: ({ onResolve }) =>
          onResolve({ filter: /^[^./]/ }, ({ kind, path }) =>
            kind === "entry-point" || ownSource.test(path) ? undefined : { path, external: true },
          ),
      },
    ],
  });
  return metafile.outputs;
});

const position = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }));

tests(declarations, {
  "server-and-engine-load-on-demand": property(
    { from: position, to: position },
    ({ from, to }, { setup: chunks }) =>
      Effect.sync(() => {
        const start = readAtStart(chunks, standaloneEntry);
        expect(start.modules).toContain("apps/local/server/src/bin.ts");
        expect(startProblem(start.modules, onDemand)).toBeUndefined();

        const files = Object.keys(chunks);
        const early = files.filter((file) => start.files.includes(file));
        const late = files.filter((file) =>
          Object.keys(chunks[file]?.inputs ?? {}).some((module) =>
            onDemand.some((pattern) => pattern.test(module)),
          ),
        );
        expect(late.length).toBeGreaterThan(0);
        const importer = early[from % early.length]!;
        const path = late[to % late.length]!;
        const eager = {
          ...chunks,
          [importer]: {
            ...chunks[importer]!,
            imports: [...chunks[importer]!.imports, { path, kind: "import-statement" }],
          },
        };
        expect(startProblem(readAtStart(eager, standaloneEntry).modules, onDemand)).toBeDefined();
      }),
    { setup: releasedChunks },
  ),
});

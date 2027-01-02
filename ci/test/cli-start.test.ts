import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import {
  type Chunks,
  engineModule,
  readAtStart,
  readWith,
  serverModule,
  standaloneEntry,
  startProblem,
} from "../src/implementation/cli-start.ts";
import declarations from "./cli-start.verifies.ts";

const ownSource = /^(?:@executor-js\/(?!local-web\/)|apps$|apps\/|fumadb-effect)/u;
const onDemand = [serverModule, engineModule];
const relay =
  /^(?:apps\/local\/server\/src\/implementation\/(?:mcp-cli|service-client|service-files)|packages\/app-management\/src\/implementation\/relay)\.ts$/u;
const otherCommands = [
  /^apps\/local\/server\/src\/(?:contracts\/auth|implementation\/cli)\.ts$/u,
  /^packages\/app-management\/src\/(?:cli|tools-cli|implementation\/tools-client)\.ts$/u,
  /^packages\/sdk\/src\/(?!contracts\/hosted-origin\.ts$)/u,
  /^@modelcontextprotocol\/sdk\/client\//u,
  /^effect\/http-api$/u,
];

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

const compiled = (chunks: Chunks): Chunks => {
  const named = (file: string) => {
    const entryPoint = chunks[file]?.entryPoint;
    if (entryPoint === standaloneEntry) return "cli.mjs";
    const hash = /-([A-Z0-9]+)\.js$/u.exec(file)?.[1];
    return hash === undefined
      ? file
      : `${entryPoint === undefined ? "chunk" : entryPoint.slice(entryPoint.lastIndexOf("/") + 1)}-${hash}.mjs`;
  };
  return Object.fromEntries(
    Object.entries(chunks).map(([file, { bytes, entryPoint, imports }]) => [
      named(file),
      {
        bytes,
        ...(entryPoint === undefined ? {} : { entryPoint: named(file) }),
        inputs: { [named(file)]: { bytesInOutput: bytes } },
        imports: imports.map(({ path, kind }) => ({ path: named(path), kind })),
      },
    ]),
  );
};

const position = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }));

tests(declarations, {
  "server-and-engine-load-on-demand": property(
    { from: position, to: position },
    ({ from, to }, { setup: chunks }) =>
      Effect.sync(() => {
        const start = readAtStart(chunks, standaloneEntry);
        expect(start.modules).toContain("apps/local/server/src/bin.ts");
        expect(start.modules).toContain("apps/local/server/src/implementation/cli.ts");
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

        const executable = compiled(chunks);
        const first = readAtStart(executable, "cli.mjs").modules;
        expect(first.filter((module) => module.startsWith("cli.ts-"))).toHaveLength(2);
        expect(startProblem(first, [serverModule])).toBeUndefined();
        const unrelated = { bytes: 1, entryPoint: "cli.ts-UNRELATED.mjs", inputs: {}, imports: [] };
        expect(
          readAtStart({ ...executable, "cli.ts-UNRELATED.mjs": unrelated }, "cli.mjs").modules,
        ).toEqual(first);
        for (const [bundle, entry] of [
          [chunks, standaloneEntry],
          [executable, "cli.mjs"],
        ] as const)
          for (const [file, chunk] of Object.entries(bundle))
            if (/(?:^|\/)cli\.ts(?:-|$)/u.test(chunk.entryPoint ?? ""))
              expect(() =>
                readAtStart({ ...bundle, [file]: { ...chunk, entryPoint: "renamed.ts" } }, entry),
              ).toThrow("1 of the 2 chunks");
      }),
    { setup: releasedChunks },
  ),
  "relay-loads-no-other-command": property(
    {},
    (_, { setup: chunks }) =>
      Effect.sync(() => {
        const files = Object.keys(chunks).filter((file) =>
          relay.test(chunks[file]?.entryPoint ?? ""),
        );
        const read = [...readWith(chunks, standaloneEntry, files).values()];
        const loaded = read.flatMap((chunk) => [
          ...Object.keys(chunk.inputs),
          ...chunk.imports.flatMap(({ path, kind }) => (kind === "dynamic-import" ? [] : [path])),
        ]);
        for (const module of ["mcp-cli", "service-client", "service-files"])
          expect(loaded).toContain(`apps/local/server/src/implementation/${module}.ts`);
        expect(loaded).toContain("packages/app-management/src/implementation/relay.ts");
        expect(
          loaded.filter((module) => otherCommands.some((pattern) => pattern.test(module))),
        ).toEqual([]);
      }),
    { runs: 1, setup: releasedChunks },
  ),
});

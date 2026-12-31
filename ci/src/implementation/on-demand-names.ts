import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Metafile } from "esbuild";
import { onDemandChunks, type EmbeddedChunks } from "./cli-chunks.ts";
import { readAtStart, standaloneEntry, type Chunks } from "./cli-start.ts";

export const onDemand = "on-demand";
export const installedPackage = "installed-package";

const script = fileURLToPath(new URL("import-names.ts", import.meta.url));
const notReadByCallers = new Set(["module.exports", "__esModule"]);

const Kinds = Schema.Record(Schema.String, Schema.String);

const ImportNames = Schema.Struct({
  names: Schema.Record(Schema.String, Kinds),
  failed: Schema.Record(Schema.String, Schema.String),
});

export const OnDemandNames = Schema.Struct({
  chunks: Schema.Record(Schema.String, Schema.Struct({ module: Schema.String, names: Kinds })),
  installed: Schema.Record(Schema.String, Schema.String),
});
export type OnDemandNames = typeof OnDemandNames.Type;

class ImportNamesUnreadable extends Schema.TaggedError<ImportNamesUnreadable>()(
  "ImportNamesUnreadable",
  { message: Schema.String },
) {}

const importNames = (
  runtime: string,
  modules: Readonly<Record<string, string>>,
  cli?: { readonly chunk: string; readonly executable: string },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-names-" });
    const input = path.join(home, "modules.json");
    const output = path.join(home, "names.json");
    yield* fs.writeFileString(input, JSON.stringify({ cli, modules }));
    const status = yield* spawner.exitCode(
      ChildProcess.make(runtime, [script, input, output], {
        cwd: home,
        env: { HOME: home, PATH: process.env.PATH ?? "" },
        extendEnv: false,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "inherit",
      }),
    );
    if (status !== 0)
      return yield* new ImportNamesUnreadable({
        message: `${runtime} exited with ${status} while loading the CLI's on-demand code`,
      });
    return yield* fs
      .readFileString(output)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ImportNames))));
  }).pipe(Effect.scoped);

const moduleOf = (entryPoint: string) =>
  entryPoint.startsWith(`${onDemand}:`)
    ? entryPoint.slice(onDemand.length + 1, -".mjs".length)
    : entryPoint.replace(`${installedPackage}:`, "");

const importerOf = ({ inputs }: Pick<Metafile, "inputs">, input: string): string | undefined => {
  const importer = Object.keys(inputs).find((file) =>
    inputs[file]?.imports.some(({ path }) => path === input),
  );
  return importer?.startsWith(`${onDemand}:`) === true
    ? importerOf({ inputs }, importer)
    : importer;
};

export const namesFromSource = (root: string, metafile: Pick<Metafile, "inputs" | "outputs">) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const start = new Set(readAtStart(metafile.outputs, standaloneEntry).files);
    const installed: Record<string, string> = {};
    for (const input of Object.keys(metafile.inputs)) {
      if (!input.startsWith(`${installedPackage}:`)) continue;
      const importer = importerOf(metafile, input);
      if (importer !== undefined) installed[input.slice(installedPackage.length + 1)] = importer;
    }
    const modules: Record<string, string> = {};
    for (const [file, { entryPoint }] of Object.entries(metafile.outputs)) {
      if (entryPoint === undefined || start.has(file)) continue;
      modules[path.basename(file)] = moduleOf(entryPoint);
    }
    const located = (module: string) => {
      const importer = installed[module];
      return importer === undefined
        ? path.join(root, module)
        : createRequire(path.join(root, importer)).resolve(module);
    };
    const locate = (keys: ReadonlyArray<string>) =>
      Object.fromEntries(keys.map((key) => [key, located(modules[key] ?? "")]));
    const byNode = yield* importNames(process.execPath, locate(Object.keys(modules)));
    // external: Node loads the real npm packages, where Bun answers `undici` with its own; only Bun loads ES modules that leave out a file's extension.
    const byBun = yield* importNames("bun", locate(Object.keys(byNode.failed)));
    const [unread] = Object.entries(byBun.failed);
    if (unread !== undefined)
      return yield* new ImportNamesUnreadable({
        message: `${modules[unread[0]]} does not load from source: ${unread[1]}`,
      });
    return OnDemandNames.make({
      installed,
      chunks: Object.fromEntries(
        Object.entries({ ...byNode.names, ...byBun.names }).map(([key, names]) => [
          key,
          {
            module: modules[key] ?? key,
            names: Object.fromEntries(
              Object.entries(names)
                .filter(([name]) => !notReadByCallers.has(name))
                .toSorted(([one], [other]) => (one < other ? -1 : 1)),
            ),
          },
        ]),
      ),
    });
  });

export const linkInstalled = (
  root: string,
  installed: OnDemandNames["installed"],
  install: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const [name, importer] of Object.entries(installed)) {
      const link = path.join(install, "runtime/node_modules", name);
      const main = createRequire(path.join(root, importer)).resolve(name);
      const folder = `/node_modules/${name}`;
      yield* fs.makeDirectory(path.dirname(link), { recursive: true });
      yield* fs.symlink(main.slice(0, main.lastIndexOf(`${folder}/`)) + folder, link);
    }
  });

export const nameProblems = (
  root: string,
  embedded: EmbeddedChunks,
  built: Chunks,
  { chunks, installed }: OnDemandNames,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const install = yield* fs.makeTempDirectoryScoped({ prefix: "executor-embedded-" });
    const executable = path.join(install, "executor");
    yield* fs.writeFileString(executable, "");
    yield* linkInstalled(root, installed, install);
    const code = path.join(install, "code");
    yield* fs.makeDirectory(code);
    const extracted = (name: string) => path.join(code, name.slice(embedded.directory.length));
    for (const [name, chunk] of embedded.chunks)
      if (name !== embedded.entry)
        yield* fs.writeFileString(
          extracted(name),
          chunk.code.toString("utf8").replaceAll(`"${embedded.directory}`, '"./'),
        );
    const { cli, onDemand: loaded } = onDemandChunks(embedded);
    const expected = new Map(
      Object.entries(built).flatMap(([file, { entryPoint }]) =>
        entryPoint === undefined ? [] : [[path.basename(file), chunks[entryPoint]] as const],
      ),
    );
    const checked = loaded.filter((name) => name !== cli);
    const covered = new Set(checked.map((name) => path.basename(name)));
    const missed = [...expected].flatMap(([file, source]) =>
      source === undefined || covered.has(file)
        ? []
        : [`${source.module} is loaded on demand, but this check does not see it`],
    );
    const { names, failed } = yield* importNames(
      "bun",
      Object.fromEntries(checked.map((name) => [name, extracted(name)])),
      { chunk: extracted(cli), executable },
    );
    const compared = checked.flatMap((name) => {
      const source = expected.get(path.basename(name));
      if (source === undefined) return [`${name} has no source to compare its names with`];
      if (failed[name] !== undefined) return [`${source.module} does not load: ${failed[name]}`];
      const wrong = Object.entries(source.names).flatMap(([wanted, kind]) => {
        const given = names[name]?.[wanted];
        return given === kind ? [] : [`${wanted} (${kind}) as ${given ?? "nothing"}`];
      });
      return wrong.length === 0
        ? []
        : [
            `import() of ${source.module} gives ${wrong.slice(0, 5).join(", ")}${wrong.length > 5 ? ` and ${wrong.length - 5} more names wrongly` : ""}`,
          ];
    });
    return [...missed, ...compared];
  }).pipe(Effect.scoped);

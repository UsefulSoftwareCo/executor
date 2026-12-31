import { build, type Metafile, type OutputFile } from "esbuild";
import ts from "typescript-5";
import manifest from "../package.json" with { type: "json" };
import { generateFrameworkReference } from "./reference.ts";
import { publishInto, scratchBeside } from "./publish-build.ts";
import { frameworkProtocol } from "../src/contracts/protocol-version.ts";
import { readFile, writeFile, mkdir, rm, readdir, copyFile, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const packages = resolve(root, "..");
const target = join(root, "dist");
const scratch = await scratchBeside(target);
const out = scratch.built;
const packagesPrefix = packages.split("\\").join("/") + "/";
const entries = Object.fromEntries(
  Object.entries(manifest.exports)
    .filter(([key]) => !key.endsWith(".json"))
    .map(([key, source]) => [key === "." ? "index" : key.slice(2), join(root, source)]),
);
await mkdir(out, { recursive: true });

const loaded = (metafile: Metafile, names: ReadonlyArray<string>, directory: string) => {
  const outputs = new Map(
    Object.entries(metafile.outputs).map(([file, output]) => [resolve(file), output]),
  );
  const kept = new Set<string>();
  const visit = (file: string) => {
    const output = outputs.get(file);
    if (output === undefined || kept.has(file)) return;
    kept.add(file);
    for (const imported of output.imports) if (!imported.external) visit(resolve(imported.path));
  };
  for (const name of names) visit(join(directory, `${name}.js`));
  return { kept, emitted: [...outputs.keys()] };
};

type Recorder = {
  readonly read: (paths: Iterable<string>) => void;
  readonly made: (name: string, content: Uint8Array) => void;
};
const recorder: Recorder | undefined = Reflect.get(
  globalThis,
  Symbol.for("executor.build.recorder"),
);
const readBy = (metafile: Metafile) =>
  recorder?.read(
    Object.keys(metafile.inputs).map((file) => resolve(file.replace(/^\(disabled\):/u, ""))),
  );

const packaged = await build({
  entryPoints: entries,
  outdir: join(out, "js"),
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  mainFields: ["module", "main"],
  conditions: ["module"],
  external: ["node:*", ...Object.keys(manifest.peerDependencies)],
  metafile: true,
});
readBy(packaged.metafile);
{
  const { kept, emitted } = loaded(packaged.metafile, Object.keys(entries), join(out, "js"));
  for (const file of emitted) if (!kept.has(file)) await rm(file);
}

const compilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  skipLibCheck: true,
  declaration: true,
  emitDeclarationOnly: true,
  allowImportingTsExtensions: true,
  rootDir: packages,
  outDir: join(out, "types"),
};
const graph = ts.createProgram(Object.values(entries), compilerOptions);
const program = ts.createProgram(
  graph
    .getSourceFiles()
    .filter(
      (file) =>
        !file.isDeclarationFile &&
        file.fileName.startsWith(packagesPrefix) &&
        !file.fileName.includes("/node_modules/"),
    )
    .map((file) => file.fileName),
  compilerOptions,
);
const emitted = program.emit();
const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
if (diagnostics.length > 0) {
  throw new Error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (file) => file,
      getNewLine: () => "\n",
    }),
  );
}

await writeFile(
  join(out, "framework-reference.json"),
  JSON.stringify(await generateFrameworkReference()),
);

async function declarations(directory: string) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) {
      await declarations(file);
      continue;
    }
    const content = await readFile(file, "utf8");
    const specifiers = [
      ...content.matchAll(/(?:from\s*|import\s*\(\s*)["'](@executor-js\/[^"']+)["']/g),
    ];
    let rewritten = content;
    for (const [, specifier] of specifiers) {
      if (!specifier) throw new Error(`Missing declaration specifier in ${file}`);
      const source = await realpath(fileURLToPath(import.meta.resolve(specifier)));
      if (!source.startsWith(packages + sep))
        throw new Error(`Unbundled declaration: ${specifier}`);
      const target = join(out, "types", relative(packages, source)).replace(/\.ts$/, ".js");
      let local = relative(dirname(file), target).split("\\").join("/");
      if (!local.startsWith(".")) local = "./" + local;
      rewritten = rewritten.replaceAll(`"${specifier}"`, JSON.stringify(local));
    }
    rewritten = rewritten.replace(
      /((?:from\s*|import\s*\(\s*)["'][.][^"']*)\.ts(["'])/g,
      "$1.js$2",
    );
    await writeFile(file, rewritten);
  }
}
await declarations(join(out, "types"));

const snapshotDirectory = join(out, ".framework");
const moduleName = (file: OutputFile) =>
  `node_modules/apps/${relative(snapshotDirectory, file.path).split("\\").join("/")}`;
const snapshot = async (
  names: ReadonlyArray<string>,
  external: Array<string>,
  sourcemap = false,
) => {
  const result = await build({
    entryPoints: Object.fromEntries(
      names.map((name) => {
        const entry = entries[name];
        if (!entry) throw new Error(`Missing snapshot entry: ${name}`);
        return [name, entry];
      }),
    ),
    outdir: snapshotDirectory,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    external,
    metafile: true,
    ...(sourcemap ? { sourcemap: "external", sourcesContent: false } : {}),
  });
  readBy(result.metafile);
  const { kept } = loaded(result.metafile, names, snapshotDirectory);
  return result.outputFiles.filter((file) => kept.has(file.path.replace(/\.map$/, "")));
};
const serverEntries = [
  "index",
  "host",
  "storage/facet",
  "contracts",
  "effect",
  "browser",
  "mcp",
  "graphql",
  "openapi",
  "skills",
  "skills/effect",
  "operations/approval",
];
const server = Object.fromEntries(
  (await snapshot(serverEntries, [])).map((file) => [moduleName(file), file.text]),
);
await writeFile(
  join(out, "runtime.json"),
  JSON.stringify({
    protocol: frameworkProtocol,
    version: manifest.version,
    server,
    browser: Object.fromEntries(
      (await snapshot(["index", "client", "effect", "react"], ["react", "react/*"])).map((file) => [
        moduleName(file),
        file.text,
      ]),
    ),
  }),
);

const chunkNames = (text: string) => text.replace(/-[A-Z0-9]{8}\.js/g, ".js");
const byCode = new Map(Object.entries(server).map(([name, text]) => [chunkNames(text), name]));
const mapped = await snapshot(serverEntries, [], true);
const maps: Record<string, unknown> = {};
for (const file of mapped) {
  if (!file.path.endsWith(".map")) continue;
  const code = mapped.find((output) => `${output.path}.map` === file.path);
  const name = code === undefined ? undefined : byCode.get(chunkNames(code.text));
  if (name !== undefined)
    maps[name] = {
      ...JSON.parse(file.text),
      sourceRoot: `${relative(out, dirname(file.path)).split("\\").join("/")}/`,
    };
}
await writeFile(join(out, "runtime.json.map"), JSON.stringify(maps));

const exports = Object.fromEntries(
  Object.entries(manifest.exports)
    .filter(([key]) => !key.endsWith(".json"))
    .map(([key, source]) => [
      key,
      {
        types: `./types/apps/${source.slice(2).replace(/\.ts$/, ".d.ts")}`,
        import: `./js/${key === "." ? "index" : key.slice(2)}.js`,
      },
    ]),
);
await writeFile(
  join(out, "package.json"),
  JSON.stringify(
    {
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      type: "module",
      sideEffects: false,
      exports: {
        ...exports,
        "./package.json": "./package.json",
        "./runtime.json": "./runtime.json",
        "./framework-reference.json": "./framework-reference.json",
      },
      files: [
        "js",
        "types",
        "runtime.json",
        "framework-reference.json",
        "check-publish.mjs",
        "README.md",
      ],
      dependencies: {
        effect: manifest.dependencies.effect,
        "@cloudflare/workers-types": manifest.devDependencies["@cloudflare/workers-types"],
      },
      peerDependencies: manifest.peerDependencies,
      peerDependenciesMeta: manifest.peerDependenciesMeta,
      publishConfig: { access: "public", tag: "beta" },
      scripts: { prepublishOnly: "node check-publish.mjs" },
    },
    null,
    2,
  ) + "\n",
);
await copyFile(join(root, "README.md"), join(out, "README.md"));
await copyFile(join(root, "scripts/check-publish.mjs"), join(out, "check-publish.mjs"));
if (recorder !== undefined)
  for (const entry of await readdir(out, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = join(entry.parentPath, entry.name);
    const name = relative(out, file).split("\\").join("/");
    recorder.made(`packages/apps/dist/${name}`, await readFile(file));
  }
await publishInto(out, target);
await scratch.remove();
console.log(`Built ${manifest.name}@${manifest.version} in ${target}`);

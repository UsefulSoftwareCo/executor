import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { build, type Plugin } from "esbuild";
import {
  chunkLoader,
  chunkProblems,
  embeddedChunks,
  onDemandChunks,
  type EmbeddedChunks,
} from "../src/implementation/cli-chunks.ts";
import { Chunks } from "../src/implementation/cli-start.ts";
import { nameProblems } from "../src/implementation/on-demand-names.ts";
import { importsKeepTheirNames } from "../src/implementation/recipes/runtime.ts";
import declarations from "./cli-chunks.verifies.ts";

const commands = ["serve", "upgrade", "login", "deploy"];
const Metafile = Schema.fromJsonString(Schema.Struct({ outputs: Chunks }));

const folder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "executor-chunks-"))),
  (directory) => Effect.sync(() => rmSync(directory, { recursive: true })),
);

const bundled = (directory: string, plugins: ReadonlyArray<Plugin>) =>
  Effect.promise(() =>
    build({
      absWorkingDir: directory,
      entryPoints: { cli: "cli.mjs" },
      outdir: "out",
      outExtension: { ".js": ".mjs" },
      bundle: true,
      splitting: true,
      format: "esm",
      platform: "node",
      minify: true,
      logLevel: "silent",
      plugins: [...plugins],
    }),
  );

const compile = (directory: string) => {
  execFileSync(
    "bun",
    [
      "build",
      "--compile",
      "--splitting",
      "--bytecode",
      "--format=esm",
      "--metafile=chunks.json",
      "cli.mjs",
      "--outfile=cli",
    ],
    { cwd: join(directory, "out"), stdio: "ignore" },
  );
  return {
    directory,
    executable: readFileSync(join(directory, "out/cli")),
    built: Schema.decodeUnknownSync(Metafile)(
      readFileSync(join(directory, "out/chunks.json"), "utf8"),
    ).outputs,
  };
};

const program = (plugins: (directory: string) => ReadonlyArray<Plugin>) =>
  Effect.gen(function* () {
    const directory = yield* folder;
    const write = (name: string, code: string) => writeFileSync(join(directory, name), code);
    write("cli.mjs", `process.env.NOTICE = "${"n".repeat(1000)}"; await import("./bin.mjs");`);
    write("shared.mjs", "export const say = (words) => console.log(words);");
    write(
      "bin.mjs",
      `import { say } from "./shared.mjs"; const load = { ${commands
        .map((name) => `${name}: () => import("./${name}.mjs")`)
        .join(
          ", ",
        )} }; say("started"); const command = await load[process.argv[2]]?.(); if (command) say(await command.ownName());`,
    );
    for (const name of commands) {
      write(
        `${name}.mjs`,
        `import { say } from "./shared.mjs"; import { again } from "./${name}-again.mjs"; say("loaded ${name}"); export const name = "${name}"; export const ownName = () => again();`,
      );
      write(
        `${name}-again.mjs`,
        `export const again = async () => (await import("./${name}.mjs")).name;`,
      );
    }
    yield* bundled(directory, plugins(directory));
    return compile(directory);
  });

const compiled = program((directory) => [importsKeepTheirNames(directory)]);
const command = Schema.Literals(commands);

const chunkOf = (embedded: EmbeddedChunks, name: string) =>
  [...embedded.chunks.keys()].find((path) => path.includes(`/${name}.mjs-`)) ?? "";

const problems = (embedded: EmbeddedChunks, built: Chunks) =>
  chunkProblems(embedded, built, "cli.mjs").join("\n");

const withCode = (
  embedded: EmbeddedChunks,
  change: (code: Buffer, name: string) => Buffer | string,
): EmbeddedChunks => ({
  ...embedded,
  chunks: new Map(
    Array.from(embedded.chunks, ([name, chunk]) => [
      name,
      { ...chunk, code: Buffer.from(change(chunk.code, name)) },
    ]),
  ),
});

const without = (executable: Buffer, name: string) => {
  const copy = Buffer.from(executable);
  for (let at = copy.indexOf(name); at >= 0; at = copy.indexOf(name, at + 1))
    if (copy[at - 1] !== 0x22) copy.write("!", at + name.length - 1);
  return copy;
};

tests(declarations, {
  "missing-chunk-is-refused": property(
    { command },
    ({ command }, { setup: { directory, executable, built } }) =>
      Effect.sync(() => {
        const intact = embeddedChunks(executable);
        const { cli, onDemand } = onDemandChunks(intact);
        expect(problems(intact, built)).toBe("");
        expect(onDemand).toHaveLength(commands.length + 1);
        const chunk = chunkOf(intact, command);
        const loads = (bytes: Buffer) => {
          const file = join(directory, "loader");
          rmSync(file, { force: true });
          writeFileSync(file, chunkLoader(bytes), { mode: 0o755 });
          return spawnSync(file, [cli, chunk], { encoding: "utf8" });
        };
        expect(loads(executable)).toMatchObject({
          status: 0,
          stdout: `started\nloaded ${command}\n`,
        });

        const damaged = without(executable, chunk);
        expect(problems(embeddedChunks(damaged), built)).toContain(
          `${chunk} is not in the executable`,
        );
        const refused = loads(damaged);
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain(chunk);
      }),
    { runs: 3, setup: compiled },
  ),
  "cut-chunk-is-refused": property(
    { command, lost: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })) },
    ({ command, lost }, { setup: { executable, built } }) =>
      Effect.sync(() => {
        const intact = embeddedChunks(executable);
        const chunk = chunkOf(intact, command);
        const cut = withCode(intact, (code, name) =>
          name === chunk ? code.subarray(0, -lost) : code,
        );
        const bytes = intact.chunks.get(chunk)?.code.length ?? 0;
        expect(problems(cut, built)).toBe(`${chunk} holds ${bytes - lost} of its ${bytes} bytes`);
      }),
    { setup: compiled },
  ),
  "chunk-that-is-not-precompiled-is-refused": property(
    { command },
    ({ command }, { setup: { executable, built } }) =>
      Effect.sync(() => {
        const intact = embeddedChunks(executable);
        const name = chunkOf(intact, command);
        const chunk = intact.chunks.get(name)!;
        const plain = {
          ...intact,
          chunks: new Map([...intact.chunks, [name, { ...chunk, precompiled: 0 }]]),
        };
        expect(problems(plain, built)).toContain(`${name} is not precompiled`);
      }),
    { setup: compiled },
  ),
  "unreachable-chunk-is-refused": property(
    { command },
    ({ command }, { setup: { executable, built } }) =>
      Effect.sync(() => {
        const intact = embeddedChunks(executable);
        const chunk = chunkOf(intact, command);
        const renamed = withCode(intact, (code) =>
          code.toString("utf8").replaceAll(`"${chunk}"`, `"${chunk.slice(0, -1)}!"`),
        );
        expect(problems(renamed, built)).toBe(`${chunkOf(intact, "bin")} does not reach ${chunk}`);
      }),
    { setup: compiled },
  ),
  "unread-import-is-refused": property(
    { command },
    ({ command }, { setup: { executable } }) =>
      Effect.sync(() => {
        const intact = embeddedChunks(executable);
        const chunk = chunkOf(intact, command);
        const rewritten = withCode(intact, (code) =>
          code.toString("utf8").replaceAll(`import("${chunk}")`, `import('${chunk}')`),
        );
        expect(() => onDemandChunks(rewritten)).toThrow(chunk);
      }),
    { setup: compiled },
  ),
  "code-that-loads-itself-runs": property(
    { command },
    ({ command }, { setup: { fixed, plain } }) =>
      Effect.sync(() => {
        const runs = ({ directory }: typeof fixed) =>
          spawnSync(join(directory, "out/cli"), [command], { encoding: "utf8" });
        expect(runs(fixed)).toMatchObject({
          status: 0,
          stdout: `started\nloaded ${command}\n${command}\n`,
        });

        const broken = embeddedChunks(plain.executable);
        const own = [...broken.chunks.keys()].find((name) => name.includes(`/${command}-`)) ?? "";
        expect(runs(plain).stderr).toMatch(/ReferenceError: require_\w+ is not defined/u);
        expect(problems(broken, plain.built)).toContain(`${own} calls require_`);

        const intact = embeddedChunks(fixed.executable);
        const chunk = chunkOf(intact, command);
        const file = Object.keys(fixed.built).find((path) => chunk.endsWith(path.slice(1))) ?? "";
        const { imports } = fixed.built[file]!;
        const itself = { path: file, kind: "dynamic-import" };
        expect(
          problems(intact, {
            ...fixed.built,
            [file]: { ...fixed.built[file]!, imports: [...imports, itself] },
          }),
        ).toBe(`${chunk} imports itself`);
      }),
    {
      runs: 2,
      setup: Effect.all({ fixed: compiled, plain: program(() => []) }),
    },
  ),
  "values-are-compared-with-names": property(
    { command },
    ({ command }, { setup: { executable, built } }) =>
      Effect.gen(function* () {
        const embedded = embeddedChunks(executable);
        const source = {
          installed: {},
          chunks: Object.fromEntries(
            Object.values(built).flatMap(({ entryPoint = "" }) => {
              const [name = ""] = entryPoint.split(".mjs-");
              return commands.includes(name)
                ? [[entryPoint, { module: name, names: { name: "string", ownName: "function" } }]]
                : [];
            }),
          ),
        };
        const compared = (from: EmbeddedChunks) =>
          Effect.map(nameProblems("/", from, built, source), (found) => found.join("\n"));
        expect(yield* compared(embedded)).toBe("");
        const chunk = chunkOf(embedded, command);
        const valueless = withCode(embedded, (code, name) =>
          name === chunk ? code.toString("utf8").replace(`"${command}"`, "undefined") : code,
        );
        expect(yield* compared(valueless)).toBe(
          `import() of ${command} gives name (string) as undefined`,
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 2, setup: compiled },
  ),
  "imports-without-cover-are-refused": property(
    { command: Schema.Literals(["serve", "login"]) },
    ({ command }) =>
      Effect.gen(function* () {
        const refusal = (loading: string) =>
          Effect.gen(function* () {
            const directory = yield* folder;
            writeFileSync(join(directory, `${command}.cjs`), "exports.run = () => undefined;");
            writeFileSync(join(directory, "cli.mjs"), `console.log(await ${loading});`);
            return yield* bundled(directory, [importsKeepTheirNames(directory)]).pipe(
              Effect.as("built"),
              Effect.catchDefect((defect) => Effect.succeed(String(defect))),
            );
          }).pipe(Effect.scoped);
        expect(yield* refusal(`import("./${command}.cjs")`)).toBe("built");
        expect(yield* refusal("import(`./${process.argv[2]}.cjs`)")).toContain(
          `cannot load ${command}.cjs by a computed path`,
        );
        expect(yield* refusal(`import("./${command}.cjs", { with: { type: "text" } })`)).toContain(
          `cannot load "./${command}.cjs" with import attributes`,
        );
      }),
    { runs: 2 },
  ),
});

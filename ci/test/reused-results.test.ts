import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { runCommand } from "@executor-js/lab/patched-copy";
import { repositoryRoot } from "@executor-js/test-policy";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { findResult, lookIn } from "../src/implementation/reuse/results.ts";
import { appsBuild } from "../src/implementation/reuse/steps.ts";
import declarations from "./reused-results.verifies.ts";

const dependency = "node_modules/.bun/dep@1/node_modules/dep";

const buildScript = `
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { helper } from "./helper.ts";
import dep from "dep";
appendFileSync(process.cwd().replace(/.packages.apps$/u, ".log"), "built\\n");
const optional = (path: string) => {
  try { return readFileSync(path, "utf8"); } catch { return "none"; }
};
const mode = optional("mode.json").trim();
const result = {
  source: readFileSync("src/a.ts", "utf8"),
  names: readdirSync("src").sort(),
  notes: optional("notes.json"),
  helper, dep, mode, node: process.version,
  setting: process.env.SAMPLE_SETTING ?? "none",
};
if (mode === "outside") readFileSync(process.env.OUTSIDE_FILE ?? "", "utf8");
if (mode === "program") execFileSync("true");
if (mode === "more output") writeFileSync("more.json", "{}");
if (mode in ${JSON.stringify({ edit: 1, "a file it did not find": 1, "a file removed": 1 })}) {
  const log = process.cwd().replace(/.packages.apps$/u, ".log");
  const waits = "waits for an edit\\n";
  const waiting = statSync(log).size + waits.length;
  appendFileSync(log, waits);
  while (statSync(log).size === waiting) {
    utimesSync(log, new Date(), new Date());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
mkdirSync("dist/deep", { recursive: true });
const recorder = Reflect.get(globalThis, Symbol.for("executor.build.recorder"));
for (const [name, text] of [
  ["result.json", JSON.stringify(result)],
  ["deep/same.txt", "the same in every build\\n"],
] as const) {
  writeFileSync(\`dist/\${name}\`, text);
  recorder?.made(\`packages/apps/dist/\${name}\`, text);
}
if (mode === "another beside it") writeFileSync("dist/deep/same.txt", "from another build\\n");
if (mode === "never ends") await new Promise(() => undefined);
if (mode === "fail") process.exit(3);
`;

const sample: Readonly<Record<string, string>> = {
  "package.json": '{ "name": "sample", "private": true, "type": "module" }\n',
  "tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
  "packages/apps/package.json": '{ "name": "apps", "private": true, "type": "module" }\n',
  "packages/apps/scripts/build.ts": buildScript,
  "packages/apps/scripts/helper.ts": 'export const helper = "first";\n',
  "packages/apps/src/a.ts": "first\n",
  "packages/apps/src/extra.txt": "not read\n",
  "notes/plan.txt": "first\n",
  [`${dependency}/package.json`]: '{ "name": "dep", "type": "module", "main": "index.js" }\n',
  [`${dependency}/index.js`]: 'export default "first";\n',
  "node_modules/.bun/dep@2/node_modules/dep/package.json":
    '{ "name": "dep", "type": "module", "main": "index.js" }\n',
  "node_modules/.bun/dep@2/node_modules/dep/index.js": 'export default "second";\n',
};

const makeCheckouts = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "reused-results-" });
  const base = yield* fs.realPath(scratch);
  const store = path.join(base, "store");
  const always = {
    CI: "",
    NODE_OPTIONS: "",
    OUTSIDE_FILE: path.join(base, "outside.txt"),
    EXECUTOR_REUSE_DIR: store,
  };
  const checkout = (name: string, files: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const root = path.join(base, name);
      const write = (file: string, text: string) =>
        fs
          .makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(path.join(root, file), text)));
      for (const [file, text] of Object.entries(files)) yield* write(file, text);
      for (const tool of [
        "ci/src/implementation/reuse",
        "scripts/reuse.ts",
        "scripts/typecheck.ts",
      ]) {
        yield* fs.makeDirectory(path.dirname(path.join(root, tool)), { recursive: true });
        yield* fs.symlink(path.join(repositoryRoot, tool), path.join(root, tool));
      }
      const log = `${root}.log`;
      yield* fs.writeFileString(log, "");
      const run = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
        runCommand(process.execPath, ["scripts/reuse.ts", ...args], {
          cwd: root,
          env: { ...always, ...env },
        });
      return {
        root,
        env: always,
        write,
        run,
        remove: (file: string) => fs.remove(path.join(root, file), { recursive: true }),
        link: (file: string, target: string) => fs.symlink(target, path.join(root, file)),
        goOn: fs.writeFileString(log, "goes on\n", { flag: "a" }),
        waits: fs.readFileString(log).pipe(Effect.map((text) => text.includes("waits"))),
        result: fs.readFileString(path.join(root, "packages/apps/dist/result.json")),
        extra: fs.exists(path.join(root, "packages/apps/dist/left-over.txt")),
        builds: fs
          .readFileString(log)
          .pipe(Effect.map((text) => text.split("\n").filter((line) => line === "built").length)),
      };
    });
  const sampleCheckout = (name: string) =>
    checkout(name, sample).pipe(
      Effect.tap((made) => made.link("node_modules/dep", ".bun/dep@1/node_modules/dep")),
    );
  yield* fs.writeFileString(path.join(base, "outside.txt"), "outside\n");
  return { base, store, checkout, sampleCheckout };
});

type Checkout = Effect.Success<ReturnType<Effect.Success<typeof makeCheckouts>["sampleCheckout"]>>;

const build = ["apps:build", "--here"];
const unchanged = "nothing it reads changed";

const typeSettings = (strict: boolean) =>
  JSON.stringify({
    compilerOptions: {
      strict,
      noEmit: true,
      skipLibCheck: true,
      module: "ESNext",
      moduleResolution: "bundler",
      allowImportingTsExtensions: true,
      allowJs: true,
      checkJs: true,
      types: [],
    },
    include: ["*"],
  });

const changes: Readonly<
  Record<
    string,
    {
      readonly reused?: true;
      readonly env?: Readonly<Record<string, string>>;
      readonly make?: (checkout: Checkout) => Effect.Effect<void, unknown>;
    }
  >
> = {
  nothing: { reused: true },
  "a file it does not read": {
    reused: true,
    make: ({ write }) => write("notes/other.txt", "new\n"),
  },
  "a source file": { make: ({ write }) => write("packages/apps/src/a.ts", "second\n") },
  "a source file added": { make: ({ write }) => write("packages/apps/src/b.ts", "new\n") },
  "a file of another kind in a folder it lists": {
    make: ({ write }) => write("packages/apps/src/other.txt", "new\n"),
  },
  "a file it looked for and did not find": {
    make: ({ write }) => write("packages/apps/notes.json", "now here\n"),
  },
  "the build script": {
    make: ({ write }) =>
      write("packages/apps/scripts/build.ts", buildScript.replace("the same in", "changed in")),
  },
  "a module the build script loads": {
    make: ({ write }) =>
      write("packages/apps/scripts/helper.ts", 'export const helper = "second";\n'),
  },
  "the package's manifest": {
    make: ({ write }) =>
      write(
        "packages/apps/package.json",
        '{ "name": "apps", "private": true, "type": "module", "imports": {} }\n',
      ),
  },
  "the root's compiler settings": {
    make: ({ write }) => write("tsconfig.json", '{ "compilerOptions": { "strict": false } }\n'),
  },
  "an installed package's code": {
    make: ({ write }) => write(`${dependency}/index.js`, 'export default "patched";\n'),
  },
  "an installed package's version": {
    make: ({ remove, link }) =>
      remove("node_modules/dep").pipe(
        Effect.andThen(link("node_modules/dep", ".bun/dep@2/node_modules/dep")),
      ),
  },
  "a package installed closer to the build": {
    make: ({ write }) =>
      write(
        "packages/apps/node_modules/dep/package.json",
        '{ "name": "dep", "type": "module", "main": "index.js" }\n',
      ).pipe(
        Effect.andThen(
          write("packages/apps/node_modules/dep/index.js", 'export default "closer";\n'),
        ),
      ),
  },
  "a setting it reads": { env: { SAMPLE_SETTING: "on" } },
  "a setting of the runtime": { env: { NODE_OPTIONS: "--no-deprecation" } },
};

const sameAsFull = (checkout: Checkout, env: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const reused = yield* checkout.result;
    expect((yield* checkout.run(["apps:build", "--fresh"], env)).exitCode).toBe(0);
    expect(reused).toBe(yield* checkout.result);
  });

const each = <const Name extends string>(names: ReadonlyArray<Name>) =>
  Object.fromEntries(names.map((change) => [change, { change }]));

const sampleSetup = Effect.gen(function* () {
  const checkouts = yield* makeCheckouts;
  const first = yield* checkouts.sampleCheckout("first");
  expect((yield* first.run(build)).exitCode).toBe(0);
  let made = 0;
  const built = new Set<string>();
  return {
    ...checkouts,
    first,
    built,
    runs: { count: 0 },
    another: Effect.suspend(() => checkouts.sampleCheckout(`other-${(made += 1)}`)),
  };
}).pipe(Effect.provide(NodeServices.layer));

const changeNames = Object.keys(changes);
const editsWhileItRuns: Readonly<
  Record<string, (checkout: Checkout) => Effect.Effect<void, unknown>>
> = {
  edit: ({ write }) => write("packages/apps/src/a.ts", "saved while it ran\n"),
  "a file it did not find": ({ write }) => write("packages/apps/notes.json", "now here\n"),
  "a file removed": ({ remove }) => remove("packages/apps/src/extra.txt"),
};
const uncertain = [
  "fail",
  "outside",
  "program",
  "more output",
  "another beside it",
  "never ends",
  "edit",
  "a file it did not find",
  "a file removed",
  "in CI",
  "damaged copy",
] as const;

const typeChanges: Readonly<Record<string, readonly [string, string, string | undefined]>> = {
  "a file it does not read": ["shared/b.txt", "export {};\n", undefined],
  "a file it imports": ["shared/size.ts", 'export const size = "one";\n', "TS2322"],
  "a new file in its folder": [
    "scripts/releases/new.ts",
    'export const wrong: number = "new";\n',
    "new.ts(1,14)",
  ],
  "a new JavaScript file in its folder": [
    "scripts/releases/new.js",
    '/** @type {number} */\nexport const wrong = "new";\n',
    "new.js(2,14)",
  ],
  "a file it imports, removed just after it passed": [
    "shared/size.ts",
    "export const size = 2;\n",
    "TS2307",
  ],
  "a package's types": [
    "node_modules/dep/index.d.ts",
    "export declare const other: number;\n",
    "TS2305",
  ],
  "the settings it extends": ["tsconfig.json", typeSettings(true), "TS7006"],
};
const typeChangeNames = Object.keys(typeChanges);

const typesCheckout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { base, checkout, store } = yield* makeCheckouts;
  const made = yield* checkout("types", {
    "package.json": '{ "name": "types", "private": true, "type": "module" }\n',
    "tsconfig.json": typeSettings(false),
    "scripts/releases/tsconfig.json": '{ "extends": "../../tsconfig.json", "include": ["*"] }',
    "scripts/releases/a.ts":
      'import { size } from "../../shared/size.ts";\nimport { count } from "dep";\nexport const sum: number = size + count;\nexport const add = (a, b) => a + b;\n',
    "shared/size.ts": "export const size = 1;\n",
    "packages/apps/package.json": '{ "name": "apps", "private": true, "type": "module" }\n',
    "node_modules/dep/package.json": '{ "name": "dep", "types": "index.d.ts" }\n',
    "node_modules/dep/index.d.ts": "export declare const count: number;\n",
  });
  const compiler = yield* fs.realPath(path.join(repositoryRoot, "node_modules/tsc-rs"));
  const native = `@tsc-rs/${process.platform}-${process.arch}`;
  yield* fs.makeDirectory(path.join(made.root, "node_modules/@tsc-rs"), { recursive: true });
  yield* fs.copy(compiler, path.join(made.root, "node_modules/tsc-rs"));
  yield* fs.copy(
    yield* fs.realPath(path.join(compiler, "..", native)),
    path.join(made.root, "node_modules", native),
  );
  const bin = path.join(made.root, "node_modules/.bin");
  yield* fs.makeDirectory(bin);
  const passed = path.join(base, "remove-after-it-passed");
  yield* fs.writeFileString(
    path.join(bin, "tsc-rs"),
    `#!/bin/sh\n"$(dirname "$0")/../tsc-rs/bin/tsc-rs" "$@"\ncode=$?\ncase "$*" in *releases*) [ -f "${passed}" ] && rm -f "$(cat "${passed}")" "${passed}" ;; esac\nexit $code\n`,
    { mode: 0o755 },
  );
  const check = made.run(["typecheck"], { PATH: `${bin}:${process.env.PATH ?? ""}` }).pipe(
    Effect.map(({ output }) => {
      const [, status = "", errors = ""] =
        /── tsc-rs -p scripts\/releases: ([^\n]*)\n([^─]*)/u.exec(output) ?? [];
      return { status, errors };
    }),
  );
  return {
    ...made,
    store,
    check,
    removeAfterItPassed: (file: string) => fs.writeFileString(passed, path.join(made.root, file)),
  };
});

const typesSetup = Effect.gen(function* () {
  const made = yield* typesCheckout;
  expect((yield* made.check).status).toMatch(/^ok in/u);
  expect((yield* made.check).status).toContain(unchanged);
  return made;
}).pipe(Effect.provide(NodeServices.layer));

tests(declarations, {
  "marked-checkouts-keep-results-local": property(
    {},
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const marker = "packages/apps/.generated/reuse/only-here";
        const { sampleCheckout, store } = yield* makeCheckouts;
        const local = yield* sampleCheckout("local");
        yield* local.write(marker, "");
        const first = yield* local.run(build);
        expect(first.exitCode, first.output).toBe(0);
        expect(first.output).toContain("its results stay here");
        expect(yield* fs.exists(store)).toBe(false);
        const again = yield* local.run(build);
        expect(again.exitCode, again.output).toBe(0);
        expect(again.output).toContain(unchanged);
        expect(yield* local.builds).toBe(1);
        expect(yield* fs.exists(path.join(local.root, marker))).toBe(true);

        const clean = yield* sampleCheckout("clean");
        expect((yield* clean.run(build)).exitCode).toBe(0);
        expect(yield* clean.builds).toBe(1);
        expect(yield* fs.exists(store)).toBe(true);
        const incoming = yield* sampleCheckout("incoming");
        yield* incoming.write(marker, "");
        expect((yield* incoming.run(build)).exitCode).toBe(0);
        expect(yield* incoming.builds).toBe(0);
        expect(yield* incoming.result).toBe(yield* clean.result);

        const types = yield* typesCheckout;
        yield* types.write(marker, "");
        expect((yield* types.check).status).toMatch(/^ok in/u);
        expect((yield* types.check).status).toContain(unchanged);
        expect(yield* fs.exists(types.store)).toBe(false);
        expect(yield* fs.exists(path.join(types.root, marker))).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 1 },
  ),
  "only-an-unchanged-build-is-reused": property(
    { change: Schema.Literals(changeNames) },
    ({ change }, { setup, reached }) =>
      Effect.gen(function* () {
        const { reused, env, make } = changes[change] ?? {};
        const other = yield* setup.another;
        const builds = reused === true || setup.built.has(change) ? 0 : 1;
        setup.built.add(change);
        const place = { root: other.root, store: setup.store };
        const look = lookIn(place, { ...process.env, ...other.env });
        const find = Effect.promise(() => findResult(place, appsBuild, look));
        const first = yield* find;
        expect(first).toBeDefined();
        if (make !== undefined) {
          yield* make(other);
          const second = yield* find;
          if (reused === true) expect(second).toEqual(first);
          else expect(second).not.toEqual(first);
        }
        const { exitCode, output } = yield* other.run(build, env);
        expect(exitCode, output).toBe(0);
        expect(yield* other.builds, output).toBe(builds);
        yield* other.write("packages/apps/dist/result.json", "damaged");
        yield* other.write("packages/apps/dist/left-over.txt", "old");
        expect((yield* other.run(build, env)).exitCode).toBe(0);
        expect(yield* other.builds).toBe(builds);
        expect(yield* other.extra).toBe(false);
        yield* sameAsFull(other, env);
        reached("compared with a full build");
      }).pipe(Effect.provide(NodeServices.layer)),
    {
      runs: 1,
      setup: sampleSetup,
      regressions: each(changeNames),
      mustReach: ["compared with a full build"],
    },
  ),
  "an-uncertain-build-is-not-kept": property(
    { change: Schema.Literals(uncertain) },
    ({ change }, { setup, reached }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const own = change !== "in CI" && change !== "damaged copy";
        const prepared = Effect.gen(function* () {
          const checkout = yield* setup.another;
          if (own) {
            yield* checkout.write("packages/apps/mode.json", `${change}\n`);
            yield* checkout.write("packages/apps/src/a.ts", `run ${run}\n`);
          }
          return checkout;
        });
        const env = change === "in CI" ? { CI: "true" } : {};
        const edit = editsWhileItRuns[change];
        const run = (setup.runs.count += 1);
        const files = path.join(setup.base, "store/files");
        const kept = new Map<string, Uint8Array>();
        if (change === "damaged copy")
          for (const name of yield* fs.readDirectory(files, { recursive: true })) {
            const file = path.join(files, name);
            if ((yield* fs.stat(file)).type !== "File") continue;
            kept.set(file, yield* fs.readFile(file));
            yield* fs.writeFileString(file, "damaged");
          }
        const buildIn = (checkout: Checkout, edited = false) =>
          Effect.gen(function* () {
            const save = fs.watch(setup.base).pipe(
              Stream.filterEffect(() => checkout.waits),
              Stream.runHead,
              Effect.andThen(edit === undefined || edited ? Effect.void : edit(checkout)),
              Effect.andThen(checkout.goOn),
            );
            const running = checkout.run(build, env);
            return yield* edit !== undefined
              ? Effect.raceFirst(running, save.pipe(Effect.andThen(Effect.never)))
              : running;
          });
        if (change !== "damaged copy") {
          const { exitCode, output } = yield* buildIn(yield* prepared);
          if (own && exitCode === 0) expect(output).toContain("is not kept for reuse");
        }
        const again = yield* prepared;
        if (edit !== undefined) yield* edit(again);
        const { exitCode, output } = yield* buildIn(again, edit !== undefined);
        for (const [file, content] of kept) yield* fs.writeFile(file, content);
        expect(exitCode, output).toBe(change === "fail" ? 3 : change === "never ends" ? 13 : 0);
        expect(yield* again.builds, output).toBe(1);
        reached("built in full");
      }).pipe(Effect.provide(NodeServices.layer)),
    {
      runs: 1,
      setup: sampleSetup,
      regressions: each(uncertain),
      mustReach: ["built in full"],
    },
  ),
  "only-an-unchanged-typecheck-is-reused": property(
    { change: Schema.Literals(typeChangeNames) },
    ({ change }, { setup, reached }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const [file = "", text = "", message] = typeChanges[change] ?? [];
        const before = yield* fs
          .readFileString(path.join(setup.root, file))
          .pipe(Effect.orElseSucceed(() => undefined));
        yield* setup.write(file, text);
        if (message === "TS2307") {
          yield* setup.removeAfterItPassed(file);
          expect((yield* setup.check).status).toMatch(/^ok in/u);
        }
        const { status, errors } = yield* setup.check;
        if (message === undefined) expect(status).toContain(unchanged);
        else {
          expect(status).toMatch(/^failed/u);
          expect(errors).toContain(message);
        }
        yield* before === undefined ? setup.remove(file) : setup.write(file, before);
        expect((yield* setup.check).status).toMatch(/^ok/u);
        reached("checked");
      }).pipe(Effect.provide(NodeServices.layer)),
    {
      runs: 1,
      setup: typesSetup,
      regressions: each(typeChangeNames),
      mustReach: ["checked"],
    },
  ),
});

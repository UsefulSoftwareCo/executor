import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { build } from "esbuild";
import { buildDesktop, releaseDefine } from "../scripts/build.ts";
import declarations from "./release-bundle.verifies.ts";

const bundled = [
  "main.cjs",
  "starter.cjs",
  "preload-host.cjs",
  "preload-app.cjs",
  "preload-menu.cjs",
] as const;

const testSwitches = ["EXECUTOR_DESKTOP_SYSTEM_DIALOGS", "EXECUTOR_DESKTOP_SPELLCHECK"] as const;

const implementation = fileURLToPath(new URL("../src/implementation/", import.meta.url));

const recordingElectron = `
export const shownByElectron = [];
export const dialog = {
  showMessageBox: (first, second) => {
    shownByElectron.push((second ?? first).message);
    return Promise.resolve({ response: 0, checkboxChecked: false });
  },
  showErrorBox: (title) => {
    shownByElectron.push(title);
  },
};
`;

const withBothSwitchesSet = `
import { createConnection, createServer } from "node:net";
import { shownByElectron } from "electron";
import { showErrorBox, showMessageBox } from "./system-dialogs.ts";
import { followSpellcheckSwitch } from "./spellcheck.ts";

const socket = process.argv[2];
let accepted = 0;
const server = createServer((connection) => {
  accepted += 1;
  connection.once("data", () =>
    connection.end(JSON.stringify({ response: 0, checkboxChecked: false }) + "\\n"),
  );
});
await new Promise((listening) => server.listen(socket, listening));
await showMessageBox({ message: "a message box" });
showErrorBox("an error box", "");
await new Promise((answered, failed) => {
  const last = createConnection(socket);
  last.once("data", () => answered());
  last.once("error", failed);
  last.write("last\\n");
});
server.close();
const spellcheckListeners = [];
followSpellcheckSwitch({ on: (event) => void spellcheckListeners.push(event) });
console.log(
  JSON.stringify({ reachedSocket: accepted - 1, shownByElectron, spellcheckListeners }),
);
`;

const Outcome = Schema.fromJsonString(
  Schema.Struct({
    reachedSocket: Schema.Number,
    shownByElectron: Schema.Array(Schema.String),
    spellcheckListeners: Schema.Array(Schema.String),
  }),
);

const switchesSetIn = (release: boolean, directory: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const script = path.join(directory, release ? "release.mjs" : "development.mjs");
    yield* Effect.promise(() =>
      build({
        stdin: { contents: withBothSwitchesSet, resolveDir: implementation, loader: "ts" },
        outfile: script,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node24",
        define: release ? releaseDefine : {},
        plugins: [
          {
            name: "recording-electron",
            setup: (plugin) => {
              plugin.onResolve({ filter: new RegExp("^electron$") }, () => ({
                path: "electron",
                namespace: "recording-electron",
              }));
              plugin.onLoad({ filter: new RegExp(".*"), namespace: "recording-electron" }, () => ({
                contents: recordingElectron,
                loader: "js",
              }));
            },
          },
        ],
      }),
    );
    const socket = path.join(directory, `${release}.sock`);
    const child = yield* spawner.spawn(
      ChildProcess.make(process.execPath, [script, socket], {
        env: { EXECUTOR_DESKTOP_SYSTEM_DIALOGS: socket, EXECUTOR_DESKTOP_SPELLCHECK: "off" },
        extendEnv: true,
        stdin: "ignore",
      }),
    );
    const [printed, complaints, exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (Number(exitCode) !== 0)
      return yield* Effect.die(
        new Error(`the ${script} run exited with ${Number(exitCode)}: ${complaints.trim()}`),
      );
    return yield* Schema.decodeEffect(Outcome)(printed.trim());
  });

const builds = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const read = (release: boolean) =>
    Effect.gen(function* () {
      const outdir = yield* fs.makeTempDirectoryScoped();
      yield* Effect.promise(() => buildDesktop({ release, outdir }));
      return Object.fromEntries(
        yield* Effect.forEach(bundled, (entry) =>
          fs.readFileString(path.join(outdir, entry)).pipe(Effect.map((text) => [entry, text])),
        ),
      ) as Record<(typeof bundled)[number], string>;
    });
  const scripts = yield* fs.makeTempDirectoryScoped();
  return {
    release: yield* read(true),
    development: yield* read(false),
    releaseWithSwitches: yield* switchesSetIn(true, scripts),
    developmentWithSwitches: yield* switchesSetIn(false, scripts),
  };
}).pipe(Effect.provide(NodeServices.layer));

tests(declarations, {
  "no-test-switches": property(
    { entry: Schema.Literals(bundled), name: Schema.Literals(testSwitches) },
    ({ entry, name }, { setup }) =>
      Effect.sync(() => {
        expect(Object.values(setup.development).some((text) => text.includes(name))).toBe(true);
        expect(setup.release[entry].includes(name)).toBe(false);
        if (name === "EXECUTOR_DESKTOP_SYSTEM_DIALOGS") {
          expect(setup.developmentWithSwitches).toMatchObject({
            reachedSocket: 2,
            shownByElectron: [],
          });
          expect(setup.releaseWithSwitches).toMatchObject({
            reachedSocket: 0,
            shownByElectron: ["a message box", "an error box"],
          });
        } else {
          expect(setup.developmentWithSwitches.spellcheckListeners).toEqual(["session-created"]);
          expect(setup.releaseWithSwitches.spellcheckListeners).toEqual([]);
        }
      }),
    { setup: builds },
  ),
});

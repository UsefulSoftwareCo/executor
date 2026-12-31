import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { writeLauncher } from "../src/implementation/recipes/cli.ts";

const root = join(import.meta.dirname, "../..");
const executor2 = `${process.platform}-${process.arch}`;
export const stable = "2.9.0";
export const beta = "2.9.0-beta.4";
export const v1 = "1.9.7";

const write = (file: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
};

const agentIsTold = "agent is told: ";
const standIn = (major: string) =>
  `#!/bin/sh\nprintf '%s\\n' "major ${major}" "$@"\nprintf '${agentIsTold}%s\\n' "$EXECUTOR_AGENT_NOTICE" >&2\n`;

export const launchers = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "npm-launcher-" });
  const pack = (name: string, executable: string, major: string) => {
    const directory = join(scratch, name);
    write(join(directory, "package", executable), standIn(major), 0o755);
    const packed = spawnSync("tar", ["-czf", "archive.tgz", "package"], { cwd: directory });
    if (packed.status !== 0) throw new Error(`tar could not pack ${name}`);
    return readFileSync(join(directory, "archive.tgz"));
  };
  const second = pack("executor-2", "executor", "2");
  const first = pack("executor-1", "bin/executor", "1");
  const server = yield* Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>>((resume) => {
      const opened = createServer((request, response) => {
        const url = request.url ?? "";
        if (url.startsWith("/releases/")) return void response.end(second);
        if (url.startsWith("/npm/")) return void response.end(first);
        if (url.startsWith("/other/")) return void response.end(second);
        response.statusCode = 404;
        response.end();
      });
      opened.listen(0, "127.0.0.1", () => resume(Effect.succeed(opened)));
    }),
    (opened) => Effect.sync(() => opened.close()),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const origin = `http://127.0.0.1:${address.port}`;
  const digest = createHash("sha256").update(second).digest("hex");
  const sha512 = createHash("sha512").update(first).digest("base64");
  for (const [folder, version] of [
    [stable, stable],
    [join(stable, "_npx"), stable],
    [beta, beta],
  ] as const) {
    const directory = join(scratch, folder);
    yield* writeLauncher(root, directory, version, { [executor2]: digest });
    write(
      join(directory, "executor-1.json"),
      JSON.stringify({
        version: v1,
        sha512: { [executor2]: sha512, [`${executor2}-musl`]: sha512 },
      }),
    );
  }
  let homes = 0;
  const home = () => join(scratch, "homes", String((homes += 1)));
  const launch = (
    version: string,
    directory: string,
    args: ReadonlyArray<string>,
    environment: Readonly<Record<string, string>> = {},
    entry = "bin.mjs",
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        mkdirSync(directory, { recursive: true });
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const child = yield* processes.spawn(
          ChildProcess.make(process.execPath, [join(scratch, version, entry), ...args], {
            cwd: directory,
            env: {
              HOME: directory,
              PATH: "/usr/bin:/bin",
              EXECUTOR_DOWNLOAD_URL: `${origin}/releases`,
              EXECUTOR_NPM_REGISTRY: `${origin}/npm`,
              ...environment,
            },
            extendEnv: false,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          }),
        );
        const [stdout, stderr, code] = yield* Effect.all(
          [
            child.stdout.pipe(Stream.decodeText(), Stream.mkString),
            child.stderr.pipe(Stream.decodeText(), Stream.mkString),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        const lines = stderr.split("\n");
        const told = lines.find((line) => line.startsWith(agentIsTold));
        return {
          stdout,
          stderr: lines.filter((line) => line !== told).join("\n"),
          notice: told?.slice(agentIsTold.length),
          code: Number(code),
        };
      }),
    ).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
  return { home, launch, origin };
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

export const files = (directory: string): Readonly<Record<string, string>> =>
  existsSync(directory)
    ? Object.fromEntries(
        readdirSync(directory, { withFileTypes: true, recursive: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name))
          .map((file) => [
            relative(directory, file).replaceAll("\\", "/"),
            readFileSync(file, "utf8"),
          ]),
      )
    : {};

export const prepare = (
  home: string,
  setup: {
    readonly executor1: "none" | "data.db" | "server-connections.json";
    readonly executor2: "none" | "failed download" | "runtime" | "data";
    readonly saved: "none" | "1" | "2" | "damaged";
    readonly chosenDirectory: boolean;
    readonly otherHome: boolean;
  },
) => {
  const standard = join(home, ".executor");
  const data = setup.chosenDirectory ? join(home, "chosen") : standard;
  if (setup.chosenDirectory && setup.otherHome) write(join(standard, "data.db"), "another setup");
  if (setup.executor1 !== "none") write(join(data, setup.executor1), "an Executor 1 setup");
  const second = setup.chosenDirectory ? undefined : join(data, "v2");
  if (setup.executor2 === "data")
    write(join(second === undefined ? data : join(second, "cli"), "installation.json"), "{}");
  if (setup.executor2 === "runtime" && second !== undefined)
    write(join(second, "launcher/2.8.0/executor"), "an Executor 2 runtime");
  if (setup.executor2 === "failed download" && second !== undefined)
    mkdirSync(join(second, "launcher/.download-1-a"), { recursive: true });
  if (setup.saved !== "none")
    write(join(data, "executor-major"), setup.saved === "damaged" ? "" : `${setup.saved}\n`);
  return { data, environment: setup.chosenDirectory ? { EXECUTOR_DATA_DIR: data } : {} };
};

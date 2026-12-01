import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { randomUUID } from "node:crypto";
import { stalledTarballPackage } from "./npm-registry.ts";

export type HangingBuild = "holds-output" | "ignores-stop";

export const hangMarker = () => `executor-page-hang-${randomUUID()}`;

export const hangingViteConfig = (kind: HangingBuild, marker: string) =>
  [
    'import { spawn } from "node:child_process";',
    'import { defineConfig } from "vite";',
    ...(kind === "ignores-stop" ? ['process.on("SIGTERM", () => {});'] : []),
    `const child = spawn(process.execPath, ["-e", ${JSON.stringify(
      `${kind === "ignores-stop" ? 'process.on("SIGTERM", () => {}); ' : ""}setInterval(() => process.stdout.write(""), 1000);`,
    )}, ${JSON.stringify(marker)}], { detached: true, stdio: ["ignore", "inherit", "inherit"] });`,
    "child.unref();",
    "await new Promise(() => setInterval(() => {}, 1000));",
    "export default defineConfig({});",
  ].join("\n");

export const withStalledInstall = (
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
) =>
  files.map((file) => {
    if (file.path !== "package.json") return file;
    const manifest = JSON.parse(file.content) as {
      readonly devDependencies?: Readonly<Record<string, string>>;
    };
    return {
      ...file,
      content: JSON.stringify({
        ...manifest,
        devDependencies: { ...manifest.devDependencies, [stalledTarballPackage]: "1.0.0" },
      }),
    };
  });

const lines = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* processes
      .string(ChildProcess.make(command, args))
      .pipe(Effect.orElseSucceed(() => ""));
    return output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  });

export const pageUnits = lines("systemctl", [
  "--user",
  "list-units",
  "--all",
  "--plain",
  "--no-legend",
  "executor-page-*",
]).pipe(Effect.map((found) => found.map((line) => line.split(/\s+/u)[0] ?? line)));

export const markedProcesses = (marker: string) =>
  Effect.map(lines("ps", ["-eo", "pid,args"]), (found) =>
    found.filter((line) => line.includes(marker)),
  );

export const expectNothingLeft = (marker: string, unitsBefore: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const left = yield* markedProcesses(marker);
    const units = (yield* pageUnits).filter((unit) => !unitsBefore.includes(unit));
    expect(left, "no process of the stopped build is left running").toEqual([]);
    expect(units, "no systemd unit of the stopped build is left").toEqual([]);
    return { left, units };
  });

export const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const started = Date.now();
    const value = yield* effect;
    return { value, ms: Date.now() - started };
  });

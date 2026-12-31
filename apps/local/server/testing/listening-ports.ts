import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem } from "effect";
import { type ChildProcess, execFileSync } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { startAppsHost } from "../../../../packages/apps-host/src/node/host-process.ts";

const linuxPorts = (pid: number) => {
  const sockets = new Set(
    readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      try {
        return readlinkSync(`/proc/${pid}/fd/${fd}`).match(/^socket:\[(\d+)\]$/)?.[1] ?? [];
      } catch {
        return [];
      }
    }),
  );
  return ["tcp", "tcp6"]
    .flatMap((family) => readFileSync(`/proc/${pid}/net/${family}`, "utf8").split("\n").slice(1))
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields[3] === "0A" && sockets.has(fields[9] ?? ""))
    .map((fields) => Number.parseInt(fields[1]!.split(":").at(-1)!, 16));
};

const otherPorts = (pid: number) =>
  execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter((line) => line.startsWith("n"))
    .map((line) => Number(line.split(":").at(-1)));

const listeningPorts = (pid: number) =>
  process.platform === "linux" ? linuxPorts(pid) : otherPorts(pid);

export const appEnginePorts = Effect.gen(function* () {
  const processes: Array<ChildProcess> = [];
  const created = (message: unknown) => {
    processes.push((message as { readonly process: ChildProcess }).process);
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => subscribe("child_process", created)),
    () => Effect.sync(() => unsubscribe("child_process", created)),
  );
  return Effect.sync(() =>
    processes
      .filter(({ spawnfile }) => /workerd(\.exe)?$/.test(spawnfile))
      .map(({ pid }) => listeningPorts(pid!)),
  );
});

export const newFormatEngine = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* startAppsHost({ directory: yield* fs.makeTempDirectoryScoped() });
}).pipe(Effect.provide(NodeServices.layer), Effect.orDie);

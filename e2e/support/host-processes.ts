import { Effect, FileSystem, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const darwin = process.platform === "darwin";
const windows = process.platform === "win32";

const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make(command, [...args], { stdout: "pipe", stderr: "pipe" }),
      );
      const [stdout] = yield* Effect.all(
        [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
        { concurrency: 2 },
      );
      return stdout;
    }),
  );

const powershell = (script: string) =>
  run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(
      `$ErrorActionPreference = "Stop"\n$ProgressPreference = "SilentlyContinue"\n${script}`,
      "utf16le",
    ).toString("base64"),
  ]);

const WindowsProcess = Schema.Struct({
  pid: Schema.Number,
  parent: Schema.Number,
  name: Schema.String,
});

const windowsProcessTable = powershell(
  `$rows = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name | ForEach-Object { @{ pid = [int] $_.ProcessId; parent = [int] $_.ParentProcessId; name = [string] $_.Name } })
ConvertTo-Json -Compress -Depth 2 -InputObject $rows`,
).pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(WindowsProcess)))),
);

const withoutExe = (name: string) => name.replace(/\.exe$/iu, "");

export interface HostProcess {
  readonly pid: number;
  readonly command: string;
}

export const hostProcesses = Effect.gen(function* () {
  if (windows)
    return (yield* windowsProcessTable).map((row): HostProcess => ({
      pid: row.pid,
      command: withoutExe(row.name),
    }));
  if (darwin)
    return (yield* run("ps", ["-axo", "pid=,comm="]))
      .split("\n")
      .flatMap((line): ReadonlyArray<HostProcess> => {
        const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
        if (match === null) return [];
        const path = match[2]!.trim();
        return [{ pid: Number(match[1]), command: path.slice(path.lastIndexOf("/") + 1) }];
      });
  const fs = yield* FileSystem.FileSystem;
  const found: Array<HostProcess> = [];
  for (const entry of yield* fs.readDirectory("/proc")) {
    if (!/^\d+$/u.test(entry)) continue;
    const stat = yield* fs
      .readFileString(`/proc/${entry}/stat`)
      .pipe(Effect.orElseSucceed(() => ""));
    if (stat === "") continue;
    found.push({
      pid: Number(entry),
      command: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")),
    });
  }
  return found;
});

export const openFiles = (pid: number) =>
  Effect.gen(function* () {
    if (darwin)
      return (yield* run("lsof", ["-nP", "-p", String(pid), "-Fn"]).pipe(
        Effect.orElseSucceed(() => ""),
      ))
        .split("\n")
        .filter((line) => line.startsWith("n"))
        .map((line) => line.slice(1));
    const fs = yield* FileSystem.FileSystem;
    const handles = yield* fs
      .readDirectory(`/proc/${pid}/fd`)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const linked: Array<string> = [];
    for (const handle of handles)
      linked.push(
        yield* fs.readLink(`/proc/${pid}/fd/${handle}`).pipe(Effect.orElseSucceed(() => "")),
      );
    return linked;
  });

export const residentBytes = (pid: number) =>
  Effect.gen(function* () {
    if (windows) {
      const row = (yield* run("tasklist", ["/fi", `PID eq ${pid}`, "/fo", "csv", "/nh"]).pipe(
        Effect.orElseSucceed(() => ""),
      )).trim();
      const kilobytes = /"([^"]*\d[^"]*)\s*K"$/u.exec(row)?.[1]?.replace(/\D/gu, "") ?? "";
      return Number(kilobytes || 0) * 1024;
    }
    if (darwin)
      return (
        Number(
          (yield* run("ps", ["-o", "rss=", "-p", String(pid)]).pipe(
            Effect.orElseSucceed(() => ""),
          )).trim() || 0,
        ) * 1024
      );
    const fs = yield* FileSystem.FileSystem;
    const status = yield* fs
      .readFileString(`/proc/${pid}/status`)
      .pipe(Effect.orElseSucceed(() => ""));
    return Number(/VmRSS:\s+(\d+) kB/u.exec(status)?.[1] ?? 0) * 1024;
  });

export interface Listener {
  readonly port: string;
  readonly pid: string;
  readonly command: string;
}

const windowsListening =
  /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/u;

export const tcpListeners = Effect.gen(function* () {
  if (windows) {
    const names = new Map(
      (yield* windowsProcessTable).map((row) => [String(row.pid), withoutExe(row.name)]),
    );
    const listeners: Array<Listener> = [];
    for (const family of ["TCP", "TCPv6"])
      for (const line of (yield* run("netstat", ["-ano", "-p", family])).split(/\r?\n/u)) {
        const match = windowsListening.exec(line);
        if (match !== null)
          listeners.push({ port: match[1]!, pid: match[2]!, command: names.get(match[2]!) ?? "" });
      }
    return listeners;
  }
  if (darwin) {
    const listeners: Array<Listener> = [];
    let pid = "";
    let command = "";
    for (const line of (yield* run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]).pipe(
      Effect.orElseSucceed(() => ""),
    )).split("\n")) {
      if (line.startsWith("p")) pid = line.slice(1);
      else if (line.startsWith("c")) command = line.slice(1);
      else if (line.startsWith("n")) {
        const port = /^(?:127\.0\.0\.1|0\.0\.0\.0|\*|\[::1\]|\[::\]):(\d+)$/u.exec(
          line.slice(1),
        )?.[1];
        if (port !== undefined) listeners.push({ port, pid, command });
      }
    }
    return listeners;
  }
  const listeners: Array<Listener> = [];
  for (const line of (yield* run("ss", ["-ltnpH"])).split("\n"))
    for (const owner of line.matchAll(/\("([^"]+)",pid=(\d+)/gu)) {
      const port = /\s(?:127\.0\.0\.1|0\.0\.0\.0|\*|\[::1\]|\[::\]):(\d+)\s/u.exec(line)?.[1];
      if (port !== undefined)
        listeners.push({ port, pid: owner[2] ?? "", command: owner[1] ?? "" });
    }
  return listeners;
});

export const processGroupPids = (processGroup: number) =>
  Effect.gen(function* () {
    if (windows) {
      const rows = yield* windowsProcessTable;
      const tree = new Set([processGroup]);
      for (let grew = true; grew;) {
        grew = false;
        for (const row of rows)
          if (tree.has(row.parent) && !tree.has(row.pid) && row.pid !== row.parent) {
            tree.add(row.pid);
            grew = true;
          }
      }
      return new Set([...tree].map(String));
    }
    if (darwin)
      return new Set(
        (yield* run("ps", ["-axo", "pid=,pgid="])).split("\n").flatMap((line) => {
          const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
          return match !== null && Number(match[2]) === processGroup ? [match[1]!] : [];
        }),
      );
    return new Set(
      (yield* run("ps", ["-o", "pid=", "-g", String(processGroup)]))
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    );
  });

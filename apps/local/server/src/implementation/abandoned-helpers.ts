import { readdir, readlink, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Effect, Option, Schedule } from "effect";
import {
  processStartedAt,
  recordedProcess,
  runProcessLookup,
  type RecordedProcess,
} from "./process-identity.ts";

// external: A pre-guard workerd has no data path in its arguments. It does hold the directory
// of its Durable Objects open. The collector holds telemetry.lock for its whole life.
// Compare open files, not path prefixes, command line substrings or a PID in a file.
const hasOpen = (pid: number, file: string) =>
  Effect.gen(function* () {
    if (process.platform === "darwin")
      return yield* runProcessLookup({ command: "/usr/sbin/lsof", cwd: "/" }, [
        "-nP",
        "-a",
        "-p",
        String(pid),
        "-Fp",
        "--",
        file,
      ]).pipe(
        Effect.map(({ code, output }) => code === 0 && output.split("\n").includes(`p${pid}`)),
      );
    return yield* Effect.tryPromise(async () => {
      const wanted = await stat(file, { bigint: true });
      const descriptors = `/proc/${pid}/fd`;
      for (const fd of await readdir(descriptors)) {
        const open = await stat(join(descriptors, fd), { bigint: true }).catch(() => undefined);
        if (open?.dev === wanted.dev && open.ino === wanted.ino) return true;
      }
      return false;
    });
  });

const processes = Effect.gen(function* () {
  const { code, output } = yield* runProcessLookup({ command: "/bin/ps", cwd: "/" }, [
    "-axww",
    "-o",
    "pid=,ppid=,comm=",
  ]);
  if (code !== 0) return [];
  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
    if (!match) return [];
    return [{ pid: Number(match[1]), parent: Number(match[2]), name: basename(match[3] ?? "") }];
  });
});

export const stopAbandonedHelpers = (directory: string, previous: RecordedProcess) =>
  Effect.gen(function* () {
    if ((yield* recordedProcess(previous)) !== "exited") return;
    const all = yield* processes;
    for (const { pid, parent, name } of all) {
      const collector =
        name === "executor-collector" ||
        (process.platform === "linux" && name === "executor-collec");
      if (!collector && name !== "workerd") continue;
      // external: An orphan goes to init, or to the per-user systemd subreaper on Linux.
      if (
        parent !== 1 &&
        !(
          process.platform === "linux" &&
          all.some((entry) => entry.pid === parent && entry.name === "systemd")
        )
      )
        continue;
      yield* Effect.gen(function* () {
        const started = yield* processStartedAt(pid);
        if (Option.isNone(started)) return;
        const helper = { pid, started: started.value, boot: previous.boot };
        if (process.platform === "linux") {
          // external: Linux comm truncates the collector name at 15 bytes. Verify the actual image.
          const program = yield* Effect.tryPromise(() => readlink(`/proc/${pid}/exe`));
          if (
            basename(program).replace(/ \(deleted\)$/u, "") !==
            (collector ? "executor-collector" : "workerd")
          )
            return;
        }
        const owns = (file: string) =>
          hasOpen(pid, join(directory, file)).pipe(Effect.orElseSucceed(() => false));
        const matches = collector
          ? yield* owns("diagnostics/collector/telemetry.lock")
          : (yield* owns("workerd/executor-app-data")) ||
            (yield* owns("apps-host/executor-apps-host"));
        if (!matches || (yield* recordedProcess(helper)) !== "running") return;
        yield* Effect.try(() => process.kill(pid, collector ? "SIGTERM" : "SIGKILL"));
        yield* recordedProcess(helper).pipe(
          Effect.repeat({
            while: (state) => state === "running",
            schedule: Schedule.spaced("50 millis"),
          }),
          Effect.timeoutOption("3 seconds"),
        );
      }).pipe(Effect.ignore);
    }
  }).pipe(Effect.ignore);

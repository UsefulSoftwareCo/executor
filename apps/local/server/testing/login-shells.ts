import { execFileSync, type ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";

export const shells = Effect.gen(function* () {
  const directory = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "login-path-"))),
    (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
  );
  const processes: Array<ChildProcess> = [];
  const created = (message: unknown) => {
    processes.push((message as { readonly process: ChildProcess }).process);
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => subscribe("child_process", created)),
    () => Effect.sync(() => unsubscribe("child_process", created)),
  );
  return (name: string) => {
    const file = join(directory, name);
    const does = (script: string) => writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return {
      file,
      does,
      leavesProcess: (seconds: number) => {
        const pipe = `${file}.pipe`;
        execFileSync("mkfifo", [pipe]);
        does(`{ sleep ${seconds}; echo stayed >&3; } 3> "${pipe}" &\nexit 0`);
        return readFile(pipe, "utf8");
      },
      asked: () => processes.filter((process) => process.spawnfile === file).length,
    };
  };
});

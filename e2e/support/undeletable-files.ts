import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const powershellString = (value: string) => `'${value.replaceAll("'", "''")}'`;

export const holdUndeletable = (directory: string, file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (process.platform !== "win32") {
      yield* Effect.addFinalizer(() => fs.chmod(directory, 0o755).pipe(Effect.ignore));
      yield* fs.chmod(directory, 0o555);
      return { how: "chmod 0o555 on its directory", release: fs.chmod(directory, 0o755) };
    }
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const holder = yield* spawner.spawn(
      ChildProcess.make(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$held = [System.IO.File]::Open(${powershellString(file)}, 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); [Console]::In.ReadLine() | Out-Null; $held.Close()`,
        ],
        { stdin: "pipe" },
      ),
    );
    const first = yield* holder.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.take(1),
      Stream.runCollect,
      Effect.timeout("30 seconds"),
    );
    if (first[0]?.trim() !== "held")
      return yield* Effect.die(
        new Error(`PowerShell did not hold ${file} open: it printed ${JSON.stringify(first)}`),
      );
    return {
      how: "a process holding a file open with no delete sharing",
      release: holder.kill({ forceKillAfter: "5 seconds" }).pipe(Effect.asVoid),
    };
  });

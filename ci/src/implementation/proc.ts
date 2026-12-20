import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { RecipeFailed, type RunOptions } from "./recipe.ts";

const describe = (command: string, args: ReadonlyArray<string>) =>
  [command, ...args].map((part) => (/\s/u.test(part) ? JSON.stringify(part) : part)).join(" ");

export const run = (
  product: string,
  log: string,
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* fs.writeFileString(log, `$ ${describe(command, args)}\n`, { flag: "a" });
      const child = yield* processes.spawn(
        ChildProcess.make(command, args, {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          env: options.env ?? {},
          extendEnv: options.extendEnv ?? true,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [code] = yield* Effect.all(
        [child.exitCode, child.all.pipe(Stream.run(fs.sink(log, { flag: "a" })))],
        { concurrency: 2 },
      );
      if (Number(code) !== 0)
        return yield* new RecipeFailed({
          product,
          reason: `${describe(command, args)} exited ${Number(code)}; see ${log}`,
        });
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(
        new RecipeFailed({ product, reason: `${describe(command, args)}: ${error.message}` }),
      ),
    ),
  );

export const capture = (
  product: string,
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* processes.string(
      ChildProcess.make(command, args, {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env: options.env ?? {},
        extendEnv: options.extendEnv ?? true,
        stdin: "ignore",
      }),
    );
  }).pipe(
    Effect.mapError(
      (error) =>
        new RecipeFailed({ product, reason: `${describe(command, args)}: ${String(error)}` }),
    ),
  );

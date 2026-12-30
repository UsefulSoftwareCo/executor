import { Effect, type Redacted, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PreviewFailed } from "../../contracts/preview.ts";

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | Redacted.Redacted<string> | undefined>;
}

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText,
    Stream.runFold(
      () => "",
      (all, chunk) => all + chunk,
    ),
  );

export const run = (command: string, args: ReadonlyArray<string>, options: RunOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          extendEnv: true,
          ...(options.env === undefined ? {} : { env: options.env }),
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [collect(child.stdout), collect(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      return { code, stdout, stderr } satisfies RunResult;
    }),
  ).pipe(
    Effect.mapError(
      (error) => new PreviewFailed({ step: `${command} ${args[0] ?? ""}`, detail: error.message }),
    ),
  );

export const runChecked = (
  step: string,
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
) =>
  run(command, args, options).pipe(
    Effect.filterOrElse(
      (result) => result.code === 0,
      (result) =>
        Effect.fail(
          new PreviewFailed({
            step,
            detail: `exit ${result.code}: ${(result.stderr || result.stdout).trim().slice(-800)}`,
          }),
        ),
    ),
  );

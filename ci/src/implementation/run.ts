import { Clock, Config, Effect, Option, Ref, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { DeployFailed, type DeployPhase, type PhaseTiming } from "../contracts/deploy.ts";

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly removeEnv?: ReadonlyArray<string>;
}

const childEnvironment = (options: RunOptions) => {
  const removed = new Set(options.removeEnv ?? []);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && !removed.has(name)) env[name] = value;
  for (const [name, value] of Object.entries(options.env ?? {}))
    if (value !== undefined) env[name] = value;
  return env;
};

export const run = (
  phase: DeployPhase,
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(command, [...args], {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env: childEnvironment(options),
        extendEnv: false,
        stdin: "ignore",
      }),
    );
    const pass = <E>(stream: Stream.Stream<Uint8Array, E>, to: NodeJS.WriteStream) =>
      stream.pipe(
        Stream.tap((chunk) => Effect.sync(() => to.write(chunk))),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runCollect,
      );
    const [out, err, code] = yield* Effect.all(
      [pass(child.stdout, process.stdout), pass(child.stderr, process.stderr), child.exitCode],
      { concurrency: "unbounded" },
    );
    const lines = [...out, ...err];
    if (Number(code) !== 0)
      return yield* new DeployFailed({
        phase,
        message: `${command} ${args.join(" ")} exited with status ${code}`,
      });
    return lines;
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(
        new DeployFailed({ phase, message: `${command} could not start: ${error.message}` }),
      ),
    ),
  );

export const output = (command: string, args: ReadonlyArray<string>, options: RunOptions = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return (yield* spawner.string(
      ChildProcess.make(command, [...args], {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env: childEnvironment(options),
        extendEnv: false,
      }),
    )).trim();
  });

export const exitStatus = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {},
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(command, [...args], {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env: childEnvironment(options),
        extendEnv: false,
        stdin: "ignore",
      }),
    );
    const [out, errors, code] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return { code: Number(code), out: out.trim(), errors: errors.trim() };
  }).pipe(Effect.scoped);

export const makePhases = Effect.map(Ref.make<ReadonlyArray<PhaseTiming>>([]), (phases) => ({
  timed:
    (phase: DeployPhase) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const start = yield* Clock.currentTimeMillis;
        const result = yield* effect;
        const end = yield* Clock.currentTimeMillis;
        yield* Ref.update(phases, (all) => [
          ...all,
          {
            phase,
            startedAt: new Date(start).toISOString(),
            seconds: Math.round(end - start) / 1000,
          },
        ]);
        return result;
      }),
  all: Ref.get(phases),
}));

export const isoNow = Effect.map(Clock.currentTimeMillis, (now) => new Date(now).toISOString());

export const runUrl = Effect.gen(function* () {
  const server = yield* Config.String("GITHUB_SERVER_URL").pipe(Config.option);
  const repository = yield* Config.String("GITHUB_REPOSITORY").pipe(Config.option);
  const run = yield* Config.String("GITHUB_RUN_ID").pipe(Config.option);
  return Option.isSome(server) && Option.isSome(repository) && Option.isSome(run)
    ? `${server.value}/${repository.value}/actions/runs/${run.value}`
    : null;
}).pipe(Effect.orElseSucceed(() => null));

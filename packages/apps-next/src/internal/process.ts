import { Effect, Fiber, Layer, PlatformError, Redacted, Sink, Stream } from "effect";
import { type ChildProcess, ChildProcessSpawner, type CommandLine } from "effect/process";
import type { HostCapabilities, ProcessHandle, ProcessRequest } from "../contract.ts";

const module = "ChildProcessSpawner";

const unsupported = (method: string, description: string) =>
  Effect.fail(PlatformError.badArgument({ module, method, description }));

const unavailable = (cause?: PlatformError.PlatformError) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module,
    method: "spawn",
    description: "Child processes are unavailable on this host",
    cause,
  });

const failure = (method: string) => (cause: unknown) =>
  PlatformError.systemError({ _tag: "Unknown", module, method, description: String(cause) });

const io = <A>(method: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: failure(method) });

// external: workerd owns any nested RPC stubs through the object returned by the call.
const rpc = <A extends object | undefined>(run: () => Promise<A>) =>
  Effect.acquireRelease(io("spawn", run), (result) =>
    Effect.sync(() => {
      if (result && Symbol.dispose in result) {
        const dispose = result[Symbol.dispose];
        if (typeof dispose === "function") dispose.call(result);
      }
    }),
  );

const unwrap = (word: CommandLine.Word) => (typeof word === "string" ? word : Redacted.value(word));

const request = (
  { command, args, options }: ChildProcess.StandardCommand,
  stdin: ReadableStream<Uint8Array>,
): ProcessRequest => ({
  command,
  args: args.map(unwrap),
  cwd: options.cwd,
  extendEnv: options.extendEnv,
  env:
    options.env === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(options.env).flatMap(([name, value]) =>
            value === undefined ? [] : [[name, unwrap(value)]],
          ),
        ),
  stdin,
});

const handle = Effect.fnUntraced(function* (
  child: ProcessHandle,
  stdin: WritableStream<Uint8Array>,
  options: ChildProcess.CommandOptions,
) {
  const exited = yield* io("exitCode", () => child.exitCode()).pipe(
    Effect.map(ChildProcessSpawner.ExitCode),
    Effect.forkScoped({ startImmediately: true }),
  );
  const exitCode = Fiber.join(exited);
  const isRunning = Effect.suspend(() => {
    const exit = exited.pollUnsafe();
    return exit === undefined ? Effect.succeed(true) : Effect.as(exit, false);
  });
  const signal = (name: string) => io("kill", () => child.kill(name));
  const kill = Effect.fnUntraced(function* (overrides?: ChildProcess.KillOptions) {
    if (!(yield* isRunning.pipe(Effect.orElseSucceed(() => true)))) return;
    const name = overrides?.killSignal ?? options.killSignal ?? "SIGTERM";
    const after = overrides?.forceKillAfter ?? options.forceKillAfter;
    yield* signal(name);
    if (after === undefined || name === "SIGKILL") return yield* Effect.asVoid(exitCode);
    yield* Effect.timeoutOrElse(Effect.asVoid(exitCode), {
      duration: after,
      orElse: () => Effect.andThen(signal("SIGKILL"), Effect.asVoid(exitCode)),
    });
  });
  yield* Effect.addFinalizer(() =>
    kill({ forceKillAfter: options.forceKillAfter ?? 500 }).pipe(Effect.ignore),
  );

  const stdout = Stream.fromReadableStream({
    evaluate: () => child.stdout,
    onError: failure("stdout"),
  });
  const stderr = Stream.fromReadableStream({
    evaluate: () => child.stderr,
    onError: failure("stderr"),
  });
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(child.pid),
    stdin: Sink.fromWritableStream({
      evaluate: () => stdin,
      onError: failure("stdin"),
    }),
    stdout,
    stderr,
    all: Stream.merge(stdout, stderr),
    exitCode,
    isRunning,
    kill,
    unref: unsupported("unref", "Executor processes belong to the invocation"),
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
});

const spawn = (capabilities: Pick<HostCapabilities, "process"> | undefined) =>
  Effect.fnUntraced(function* (command: ChildProcess.Command) {
    if (command._tag !== "StandardCommand")
      return yield* unsupported("spawn", "Executor does not support process pipelines");
    const options = command.options;
    if (
      (options.shell !== undefined && options.shell !== false) ||
      options.detached !== undefined ||
      options.windowsHide !== undefined ||
      options.additionalFds !== undefined ||
      (options.stdin ?? "pipe") !== "pipe" ||
      (options.stdout ?? "pipe") !== "pipe" ||
      (options.stderr ?? "pipe") !== "pipe"
    )
      return yield* unsupported(
        "spawn",
        "Executor supports direct commands with piped stdin, stdout and stderr",
      );

    if (options.extendEnv && Object.values(options.env ?? {}).includes(undefined))
      return yield* unsupported("spawn", "Executor cannot unset inherited environment variables");

    // external: reading an absent capability through a workerd RPC stub rejects the property lookup.
    const host = yield* rpc(async () => capabilities?.process).pipe(Effect.mapError(unavailable));
    if (host === undefined) return yield* Effect.fail(unavailable());

    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    const close = Effect.promise(() => pipe.writable.close().catch(() => undefined));
    const result = yield* rpc(() => host.spawn(request(command, pipe.readable))).pipe(
      Effect.onError(() => close),
    );
    if (!result.ok) {
      yield* close;
      const { reason, message } = result.error;
      return yield* Effect.fail(
        PlatformError.systemError({
          _tag:
            reason === "NotFound" || reason === "PermissionDenied" || reason === "Busy"
              ? reason
              : "Unknown",
          module,
          method: "spawn",
          description: message,
        }),
      );
    }

    const child = yield* handle(result.value, pipe.writable, options);
    yield* Effect.addFinalizer(() => close);
    return child;
  }, Effect.uninterruptible);

export const layer = (capabilities: Pick<HostCapabilities, "process"> | undefined) =>
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(spawn(capabilities)),
  );

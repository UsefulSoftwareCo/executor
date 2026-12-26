import { Effect, Schema } from "effect";

// external: V8 optimizes a WebAssembly module on up to 16 threads, each taking up to 60 MB for esbuild, and workerd keeps that memory.
export const memoryFlags: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-flush-liftoff-code",
  "--wasm-num-compilation-tasks=1",
];

const FlagRefused = Schema.Struct({
  _tag: Schema.Literal("SystemError"),
  detail: Schema.Struct({
    stderr: Schema.String.check(Schema.isIncluding("unrecognized V8 flag")),
  }),
});
const flagRefused = Schema.is(FlagRefused);

// external: workerd does not start with a flag its V8 no longer has.
export const withMemoryFlags = <A, E, R>(start: Effect.Effect<A, E, R>, flags = memoryFlags) =>
  Effect.suspend(() => {
    const given = (process.env.ALCHEMY_WORKERD_V8_FLAGS ?? "")
      .split(/\s+/)
      .filter((flag) => flag !== "" && !flags.includes(flag));
    const startWith = (chosen: ReadonlyArray<string>) =>
      Effect.suspend(() => {
        process.env.ALCHEMY_WORKERD_V8_FLAGS = [...chosen, ...given].join(" ");
        return start;
      });
    return startWith(flags).pipe(
      Effect.catchIf(flagRefused, () =>
        Effect.logWarning(
          "The app runtime refused a V8 flag, so it starts without the flags that save memory",
        ).pipe(Effect.andThen(startWith([]))),
      ),
    );
  });

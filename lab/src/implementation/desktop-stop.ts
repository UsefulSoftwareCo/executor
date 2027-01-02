import { Effect, Option, Schema } from "effect";
import type { DesktopExit } from "../contracts/desktop.ts";

export interface StoppableProcess {
  readonly exit: Promise<DesktopExit>;
  readonly hasExited: () => boolean;
  readonly askToQuit: Effect.Effect<void>;
  readonly kill: () => void;
}

export type StopOutcome =
  | { readonly kind: "exited"; readonly exit: DesktopExit }
  | { readonly kind: "still running"; readonly killed: Option.Option<DesktopExit> };

const killedWithinMillis = 5_000;

export const stopProcess = (target: StoppableProcess, quitWithinMillis: number) =>
  Effect.gen(function* () {
    const exited = (millis: number) =>
      Effect.promise(() => target.exit).pipe(Effect.timeoutOption(millis));
    if (target.hasExited())
      return { kind: "exited", exit: yield* Effect.promise(() => target.exit) } as StopOutcome;
    yield* target.askToQuit.pipe(Effect.timeoutOption(quitWithinMillis));
    const exit = yield* exited(quitWithinMillis);
    if (Option.isSome(exit)) return { kind: "exited", exit: exit.value } as StopOutcome;
    yield* Effect.sync(() => target.kill());
    return { kind: "still running", killed: yield* exited(killedWithinMillis) } as StopOutcome;
  });

export const unclosedOutput = (closed: Promise<void>, withinMillis: number, within: string) =>
  Effect.promise(() => closed).pipe(
    Effect.timeoutOption(withinMillis),
    Effect.map((ended) =>
      Option.isSome(ended)
        ? Option.none<string>()
        : Option.some(
            `its output had not closed ${within} after it exited, so an uncaught error it wrote last may have been missed; any uncaught errors listed are only those that had arrived.`,
          ),
    ),
  );

const UncaughtLine = Schema.Struct({
  message: Schema.Literal("Desktop uncaught exception"),
  level: Schema.Literal("ERROR"),
  annotations: Schema.Struct({
    exceptionOrigin: Schema.String,
    closing: Schema.optional(Schema.String),
    error: Schema.String,
  }),
});
const decodeUncaught = Schema.decodeUnknownOption(Schema.fromJsonString(UncaughtLine));

export const uncaughtErrors = (output: string): ReadonlyArray<string> =>
  output.split("\n").flatMap((line) =>
    Option.match(decodeUncaught(line.trim()), {
      onNone: () => [],
      onSome: ({ annotations }) => [
        `${annotations.exceptionOrigin}${
          annotations.closing === undefined ? "" : `, while closing ${annotations.closing}`
        }: ${annotations.error}`,
      ],
    }),
  );

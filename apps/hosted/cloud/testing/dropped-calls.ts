import type { CacheCommand } from "@executor-js/app-cache/contracts";
import { Clock, Effect, Fiber, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { RpcCallError } from "alchemy/Rpc";
import { cacheCalls } from "../src/implementation/cache-calls.ts";

export interface Drop {
  readonly message: string;
  readonly overloaded?: boolean;
  readonly retryable?: boolean;
  readonly remote?: boolean;
}

const failure = (drop: Drop) =>
  new RpcCallError({ method: "cache", cause: Object.assign(new Error(drop.message), drop) });

export const supervisorCalls = (
  answer: (command: CacheCommand) => Effect.Effect<unknown, unknown>,
) => {
  const received: Array<{ readonly stub: number; readonly at: number }> = [];
  const spans: Array<Tracer.NativeSpan> = [];
  let opened = 0;
  let next: { readonly drop: Drop; readonly answered: boolean } | undefined;
  const calls = cacheCalls(() => {
    opened += 1;
    const id = opened;
    let broken: RpcCallError | undefined;
    return {
      cache: (command: CacheCommand) =>
        Effect.gen(function* () {
          received.push({ stub: id, at: yield* Clock.currentTimeMillis });
          yield* Effect.yieldNow;
          if (broken !== undefined) return yield* broken;
          if (next === undefined) return yield* answer(command);
          const { drop, answered } = next;
          next = undefined;
          broken = failure(drop);
          if (answered) yield* answer(command);
          return yield* broken;
        }),
    };
  });
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const start = (command: CacheCommand) =>
    calls
      .send(command.operation, (stub) => stub.cache(command))
      .pipe(
        Effect.withSpan("cache"),
        Effect.withTracer(tracer),
        Effect.catch(() => Effect.succeed("failed")),
      );
  return {
    received,
    dropNext: (drop: Drop, answered = false) =>
      Effect.sync(() => {
        next = { drop, answered };
      }),
    run: (command: CacheCommand) =>
      Effect.gen(function* () {
        const running = yield* start(command).pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        const answer = yield* Fiber.join(running);
        return { answer, recorded: Object.fromEntries(spans.at(-1)?.attributes ?? []) };
      }),
    runTogether: (commands: ReadonlyArray<CacheCommand>) =>
      Effect.gen(function* () {
        const running = yield* Effect.forEach(commands, start, { concurrency: "unbounded" }).pipe(
          Effect.forkChild,
        );
        yield* TestClock.adjust("1 second");
        return yield* Fiber.join(running);
      }),
  };
};

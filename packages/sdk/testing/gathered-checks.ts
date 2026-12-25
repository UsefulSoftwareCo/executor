import { Clock, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { gathered } from "../src/implementation/gathered.ts";

export const never = -1;
export const limits = [60, 120];

export interface AskedCheck {
  readonly at: number;
  readonly cancelledAfter: number;
}
export type Lost = "fails" | "hangs";

export const askTogether = (input: {
  readonly asked: ReadonlyArray<AskedCheck>;
  readonly took: number;
  readonly lost: (tried: number, items: number) => Lost | undefined;
}) =>
  Effect.gen(function* () {
    const tries: Array<number> = [];
    let running = 0;
    let mostRunning = 0;
    const check = yield* gathered(
      (items: ReadonlyArray<number>) =>
        Effect.gen(function* () {
          const lost = input.lost(tries.push(items.length), items.length);
          mostRunning = Math.max(mostRunning, ++running);
          const began = yield* Clock.currentTimeMillis;
          if (lost === "hangs")
            yield* Effect.sleep(60_000).pipe(Effect.onInterrupt(() => Effect.sleep(1_000)));
          yield* Effect.sleep(input.took);
          if (lost === "fails") return yield* Effect.fail("failed" as const);
          return items.map((item) => ({ item, began }));
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              running -= 1;
            }),
          ),
        ),
      limits,
    );
    const asking = yield* Effect.forEach(input.asked, ({ at, cancelledAfter }, item) =>
      Effect.forkChild(
        Effect.gen(function* () {
          yield* Effect.sleep(at);
          const asked = yield* Clock.currentTimeMillis;
          const answer = yield* cancelledAfter === never
            ? check(item)
            : Effect.timeoutOrElse(check(item), {
                duration: cancelledAfter,
                orElse: () => Effect.succeed("cancelled" as const),
              });
          const answered = yield* Clock.currentTimeMillis;
          return answer === "cancelled" ? answer : { ...answer, asked, answered };
        }),
        { startImmediately: true },
      ),
    );
    for (let passed = 0; passed < 3_000; passed += 5) yield* TestClock.adjust(5);
    const outcomes = yield* Effect.forEach(asking, (fiber) => Fiber.await(fiber));
    return {
      tries,
      mostRunning,
      answers: outcomes.map((exit) => (Exit.isSuccess(exit) ? exit.value : ("failed" as const))),
    };
  });

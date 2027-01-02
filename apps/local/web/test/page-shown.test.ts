import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Option, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { onReturn, whileHidden } from "../src/contracts/page-shown.ts";
import declarations from "./page-shown.verifies.ts";

const Trouble = Schema.Literals(["silence", "storage", "transport"]);
const WhileHidden = Schema.Literals(["nothing", "title"]);

tests(declarations, {
  "a-hidden-tab-gives-its-connections-back": property(
    { trouble: Trouble, hidden: WhileHidden },
    ({ trouble, hidden }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        yield* Effect.gen(function* () {
          const log = yield* Queue.unbounded<string>();
          const see = (expected: string) =>
            Queue.take(log).pipe(Effect.map((seen) => expect(seen).toBe(expected)));
          const read = (answer: "title" | typeof Trouble.Type) =>
            Stream.unwrap(
              Effect.acquireRelease(Queue.offer(log, "opened"), () =>
                Queue.offer(log, "closed"),
              ).pipe(
                Effect.map(
                  (): Stream.Stream<
                    AsyncResult.AsyncResult<string, { readonly _tag: string }>,
                    string
                  > => {
                    switch (answer) {
                      case "title":
                        return Stream.concat(
                          Stream.make(AsyncResult.success("Larder")),
                          Stream.never,
                        );
                      case "storage":
                        return Stream.concat(
                          Stream.make(AsyncResult.fail({ _tag: "StorageError" })),
                          Stream.never,
                        );
                      case "transport":
                        return Stream.fail("offline");
                      case "silence":
                        return Stream.never;
                    }
                  },
                ),
              ),
            );
          const background = Effect.gen(function* () {
            let answer: "title" | typeof Trouble.Type = trouble;
            const title = hidden === "title";
            const titles = yield* Queue.unbounded<string>();
            yield* whileHidden(
              Stream.suspend(() => read(answer)),
              title,
            ).pipe(
              Stream.runForEach((result) => Queue.offer(titles, result.value)),
              Effect.forkScoped,
            );
            if (title) {
              yield* see("opened");
              if (trouble !== "transport") {
                yield* clock.sleeping("5 seconds");
                yield* clock.advance("5 seconds");
              }
              yield* see("closed");
              answer = "title";
              yield* clock.sleeping("15 seconds");
              yield* clock.advance("15 seconds");
              yield* see("opened");
              expect(yield* Queue.take(titles)).toBe("Larder");
              yield* see("closed");
            } else {
              yield* Effect.yieldNow;
              yield* clock.advance("1 hour");
              expect(yield* Queue.size(log)).toBe(0);
            }
          }).pipe(Effect.scoped);
          yield* background;
          const answers = yield* Queue.unbounded<string>();
          const stream = trouble === "storage" ? read("storage") : read("silence");
          yield* onReturn(stream).pipe(
            Stream.runForEach((result) =>
              Queue.offer(
                answers,
                Option.match(AsyncResult.error(result), {
                  onNone: () => "ok",
                  onSome: (error) => error._tag,
                }),
              ),
            ),
            Effect.forkScoped,
          );
          yield* see("opened");
          yield* clock.sleeping("10 seconds");
          yield* clock.advance("9 seconds");
          expect(yield* Queue.size(answers)).toBe(0);
          const error = yield* Effect.raceFirst(
            Queue.take(answers),
            clock.advance("1 second").pipe(Effect.andThen(Effect.never)),
          );
          expect(error).toBe(trouble === "storage" ? "StorageError" : "LiveConnectionLost");
        }).pipe(Effect.scoped, Effect.provideService(Clock.Clock, clock.clock));
      }),
    {
      runs: 1,
      regressions: Object.fromEntries(
        Trouble.literals.flatMap((trouble) =>
          WhileHidden.literals.map((hidden) => [`${trouble}, ${hidden}`, { trouble, hidden }]),
        ),
      ),
    },
  ),
});

import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Effect, Fiber, Schema, Stream } from "effect";
import { liveQuery } from "../testing/live-answers.ts";
import declarations from "./live-answers.verifies.ts";

const mostWaiting = 1;

tests(declarations, {
  "one-answer-waits-for-a-slow-viewer": property(
    {
      read: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      changes: Schema.Int.check(Schema.isBetween({ minimum: 6, maximum: 30 })),
    },
    ({ read, changes }) =>
      Effect.gen(function* () {
        const live = yield* liveQuery((state) => ({ state }));
        const received: Array<{ readonly value: unknown; readonly revision: number }> = [];
        const reading = yield* Deferred.make<void>();
        const newest = { state: read - 1 + changes };
        const viewer = yield* live.settled(
          live.answers.pipe(
            Stream.tap((answer) => {
              received.push(answer);
              return received.length === read ? Deferred.await(reading) : Effect.void;
            }),
            Stream.takeUntil(({ value }) => (value as typeof newest).state === newest.state),
            Stream.runDrain,
          ),
        );
        yield* Effect.replicateEffect(live.change, read - 1, { discard: true });
        expect(received.map(({ value }) => value)).toEqual(
          Array.from({ length: read }, (_, state) => ({ state })),
        );

        yield* Effect.replicateEffect(live.change, changes, { discard: true });
        expect(received.length).toBe(read);
        expect(live.made() - read).toBe(mostWaiting);

        yield* live.settled(Deferred.succeed(reading, undefined));
        yield* Fiber.join(viewer);
        expect(received.at(-1)?.value).toEqual(newest);
        expect(received.map(({ revision }) => revision)).toEqual(received.map((_, index) => index));
      }).pipe(Effect.scoped),
    { runs: 24 },
  ),
});

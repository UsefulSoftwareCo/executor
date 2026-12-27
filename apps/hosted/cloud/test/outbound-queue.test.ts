import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { atOnce, startOutboundWorkers } from "../testing/outbound-queue/workerd.ts";
import { productionFlags } from "../testing/production-workers.ts";
import declarations from "./outbound-queue.verifies.ts";

const setup = Effect.acquireRelease(
  Effect.flatMap(productionFlags("AppData"), (flags) =>
    Effect.promise(() => startOutboundWorkers(flags)),
  ),
  (workers) => Effect.promise(() => workers.stop()),
);

const ended = {
  "cancelled while running": {
    step: (requests: number) => ({ requests, path: "stuck", cancelOnceReceived: atOnce }) as const,
    outcome: "cancelled",
    fits: true,
  },
  "cancelled while waiting": {
    step: (requests: number) => ({ requests, path: "stuck", cancelOnceReceived: atOnce }) as const,
    outcome: "cancelled",
    fits: false,
  },
  "cancelled but never stopped": {
    step: (requests: number) => ({ requests, path: "deaf", cancelOnceReceived: atOnce }) as const,
    outcome: "cancelled",
    fits: false,
  },
  failed: {
    step: (requests: number) => ({ requests, path: "broken" }) as const,
    outcome: "failed",
    fits: false,
  },
  "never read": {
    step: (requests: number) => ({ requests, path: "unread" }) as const,
    outcome: "answered",
    fits: false,
  },
};
const Ending = Schema.Literals([
  "cancelled while running",
  "cancelled while waiting",
  "cancelled but never stopped",
  "failed",
  "never read",
]);

tests(declarations, {
  "every-request-gets-its-turn": property(
    { over: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 70 })) },
    ({ over }, { setup: workers }) =>
      Effect.gen(function* () {
        const requests = atOnce + over;
        const { steps, service } = yield* Effect.promise(() =>
          workers.run([{ requests, path: "slow" }]),
        );
        expect(steps).toEqual([{ answered: requests }]);
        expect(service.received).toBe(requests);
        expect(service.most).toBe(atOnce);
      }),
    { runs: 4, setup },
  ),
  "ended-requests-give-their-place-back": property(
    {
      endings: Schema.Array(Ending).check(Schema.isBetweenLength(1, 3)),
      over: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })),
    },
    ({ endings, over }, { setup: workers }) =>
      Effect.gen(function* () {
        const every: ReadonlyArray<ReadonlyArray<typeof Ending.Type>> = [
          endings,
          ["cancelled while running", "cancelled while waiting", "never read"],
          ["cancelled but never stopped"],
        ];
        for (const run of every) {
          const sent = run.map((ending) => (ended[ending].fits ? atOnce : atOnce + over));
          const after = atOnce + over;
          const { steps, service } = yield* Effect.promise(() =>
            workers.run([
              ...run.map((ending, index) => ended[ending].step(sent[index] ?? 0)),
              { requests: after, path: "slow" },
            ]),
          );
          expect(steps).toEqual([
            ...run.map((ending, index) => ({ [ended[ending].outcome]: sent[index] })),
            { answered: after },
          ]);
          expect(service.most).toBe(atOnce);
          if (run.includes("failed")) continue;
          expect(service.received).toBe(
            run.reduce(
              (received, ending, index) =>
                received + (ended[ending].outcome === "cancelled" ? atOnce : (sent[index] ?? 0)),
              after,
            ),
          );
        }
      }),
    { runs: 4, setup },
  ),
});

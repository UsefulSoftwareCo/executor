import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { checkedAgainAt, nextAlarm } from "../src/worker/next-alarm.ts";
import { startAnswers } from "../testing/start-answers.ts";
import { type Due, statelessHostWith } from "../testing/stateless-host.ts";
import declarations from "./suspended-starts.verifies.ts";

const moment = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }));
const time = Schema.NullOr(moment);
const starts = { wake: time, events: time, outbox: time, heldUntil: time };
const later = { recheck: time, delivery: time };

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

tests(declarations, {
  "due-work-waits": property(
    {},
    () =>
      Effect.gen(function* () {
        const starts = startAnswers();
        const host = yield* statelessHostWith(starts.capabilities);
        yield* promise(() => host.pause(1_000));
        const wakes = () => host.observed().wakes.length;
        const before = wakes();
        const askedDuring = (work: () => Promise<unknown>) =>
          promise(async () => {
            const asked = starts.asked().length;
            await work();
            return starts.asked().length - asked;
          });
        const redeploy = async () => {
          expect((await host.redeploy()).ok, host.output()).toBe(true);
        };
        starts.answer("refused");
        const refused = yield* askedDuring(async () => {
          await host.json("POST", "/schedule?in=500");
          await host.pause(3_000);
          await redeploy();
        });
        expect(refused, host.output()).toBeGreaterThan(1);
        expect(refused, host.output()).toBeLessThan(10);
        starts.answer("unread");
        const unread = yield* askedDuring(async () => {
          await host.json("POST", "/schedule?in=-3600000");
          await host.pause(1_000);
          await Promise.all(Array.from({ length: 5 }, () => host.json("GET", "/due")));
          await host.pause(500);
        });
        expect(unread, host.output()).toBe(1);
        yield* promise(redeploy);
        yield* promise(() => host.pause(1_000));
        expect(wakes(), host.output()).toBe(before);
        expect(new Set(starts.asked())).toEqual(new Set(["organization:local"]));
        starts.answer("allowed");
        const ended = yield* promise(() =>
          host.observedUntil((seen) => seen.wakes[before]?.endedAt ?? undefined, 15_000),
        );
        expect(ended, host.output()).toBeDefined();
        const due = yield* promise(() => host.json<ReadonlyArray<Due>>("GET", "/due"));
        expect(due.map((each) => each.doneAt !== null)).toEqual([true, true]);
        yield* promise(() => host.pause(1_000));
        expect(wakes(), host.output()).toBe(before + 1);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "nothing-due-comes-before-the-next-question": property(
    {
      ...starts,
      ...later,
      now: moment,
      startsWait: Schema.Literals([0, 100]),
      unansweredUntil: time,
      databaseFull: Schema.Boolean,
    },
    ({ wake, events, outbox, heldUntil, recheck, delivery, ...rest }) =>
      Effect.sync(() => {
        const { now, startsWait, unansweredUntil, databaseFull } = rest;
        const earliest = (...times: ReadonlyArray<number | null>) =>
          times.reduce(
            (first, at) => (first === null || (at !== null && at < first) ? at : first),
            null,
          );
        const at = nextAlarm({ wake, events, outbox, heldUntil, recheck, delivery, ...rest });
        const asks = unansweredUntil !== null && (databaseFull || unansweredUntil > now + 5);
        const due = databaseFull ? [] : [wake, events, outbox, heldUntil];
        const possible = (asks ? [unansweredUntil] : due).map((each) =>
          each !== null && startsWait > 0 ? Math.max(each, now + startsWait) : each,
        );
        expect(at).toBe(earliest(...possible, recheck, delivery));
        if (startsWait > 0 && at !== null && at <= now) expect([recheck, delivery]).toContain(at);
        if (databaseFull && unansweredUntil !== null) expect(at).not.toBeNull();
      }),
  ),
  "a-long-delivery-is-checked-now-and-then": property(
    {
      deadline: moment,
      now: moment,
      every: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    },
    ({ deadline, now, every }) =>
      Effect.sync(() => {
        const at = checkedAgainAt(deadline, now, every);
        expect(at).toBe(deadline > now ? deadline : now + every);
        const delivery = nextAlarm({
          now,
          startsWait: 0,
          unansweredUntil: null,
          databaseFull: false,
          wake: null,
          events: null,
          outbox: null,
          heldUntil: null,
          recheck: null,
          delivery: at,
        });
        expect(delivery).toBeGreaterThan(now);
      }),
  ),
});

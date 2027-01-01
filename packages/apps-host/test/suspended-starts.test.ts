import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { checkedAgainAt, nextAlarm } from "../src/worker/next-alarm.ts";
import { startAnswers, type StartQuestion } from "../testing/start-answers.ts";
import { type Due, type StatelessHost, statelessHostWith } from "../testing/stateless-host.ts";
import declarations from "./suspended-starts.verifies.ts";

const moment = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }));
const time = Schema.NullOr(moment);
const starts = { wake: time, events: time, outbox: time, heldUntil: time };
const later = { recheck: time, delivery: time };

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const longestWaitMs = (unanswered: number) => Math.min(120_000, 5_000 * 2 ** (unanswered - 1));
const alarmMarginMs = 5;
const shortestWaitMs = (unanswered: number) => longestWaitMs(unanswered) / 2 - alarmMarginMs;
const askedTooSoon = (questions: ReadonlyArray<StartQuestion>) =>
  questions.filter((question, unanswered) => {
    const last = questions[unanswered - 1];
    return last !== undefined && question.at - last.at < shortestWaitMs(unanswered);
  });
const mostQuestions = (ms: number, unanswered = 1): number =>
  ms < shortestWaitMs(unanswered)
    ? unanswered
    : mostQuestions(ms - shortestWaitMs(unanswered), unanswered + 1);

const shortWaits = (ms: number) =>
  Array.from({ length: Math.ceil(ms / 30_000) }, (_, at) => Math.min(30_000, ms - at * 30_000));
const inTheHostsTime =
  (timekeeper: Pick<StatelessHost, "call">) =>
  <A>(ms: number, work: () => Promise<A>): Effect.Effect<A | undefined> => {
    const passed = Effect.forEach(shortWaits(ms), (part) =>
      Effect.map(
        promise(() => timekeeper.call("GET", `/wait?ms=${part}`)),
        (answer) => expect(answer.status, answer.text).toBe(200),
      ),
    ).pipe(Effect.as(undefined));
    return Effect.raceFirst(promise(work), passed);
  };

tests(declarations, {
  "due-work-waits": property(
    {},
    () =>
      Effect.gen(function* () {
        const starts = startAnswers();
        const host = yield* statelessHostWith(starts.capabilities);
        const within = inTheHostsTime(yield* promise(() => host.neighbour()));
        yield* promise(() => host.pause(1_000));
        const wakes = () => host.observed().wakes.length;
        const before = wakes();
        const askedDuring = (work: (first: () => Promise<StartQuestion>) => Effect.Effect<void>) =>
          Effect.gen(function* () {
            const asked = starts.asked().length;
            yield* work(() => starts.firstAsked(host.app, asked));
            return starts.askedOf(host.app, asked);
          });
        const redeploy = promise(async () => {
          expect((await host.redeploy()).ok, host.output()).toBe(true);
        });
        const refused = yield* askedDuring((first) =>
          Effect.gen(function* () {
            starts.answer("refused");
            yield* promise(() => host.json("POST", "/schedule?in=500"));
            expect(yield* within(3_000, first), host.output()).toBeDefined();
            yield* promise(() => host.pause(2_500));
            yield* redeploy;
          }),
        );
        expect(refused.questions.length, host.output()).toBeGreaterThan(1);
        expect(refused.questions.length, host.output()).toBeLessThan(10);
        const firstUnread = starts.asked().length;
        const unread = yield* askedDuring((first) =>
          Effect.gen(function* () {
            starts.answer("unread");
            yield* promise(() => host.json("POST", "/schedule?in=-3600000"));
            expect(yield* within(1_500, first), host.output()).toBeDefined();
            yield* promise(() => host.pause(1_000));
            yield* promise(() =>
              Promise.all(Array.from({ length: 5 }, () => host.json("GET", "/due"))),
            );
            yield* promise(() => host.pause(500));
          }),
        );
        expect(unread.questions.length, host.output()).toBeLessThanOrEqual(
          mostQuestions(unread.sinceTheFirstMs),
        );
        expect(askedTooSoon(unread.questions), host.output()).toEqual([]);
        const byTheDeploy = (yield* askedDuring(() => redeploy)).questions;
        const oneByTheDeploy = 1;
        yield* promise(() => host.pause(1_000));
        expect(wakes(), host.output()).toBe(before);
        starts.answer("allowed");
        const firstAllowed = starts.asked().length;
        const unanswered = starts.askedOf(host.app, firstUnread);
        expect(unanswered.questions.length, host.output()).toBeLessThanOrEqual(
          mostQuestions(unanswered.sinceTheFirstMs) + oneByTheDeploy,
        );
        const ended = yield* within(longestWaitMs(unanswered.questions.length) + 5_000, () =>
          host.wakeEnded(before).then(() => true),
        );
        expect(ended, host.output()).toBe(true);
        const allowed = starts.askedOf(host.app, firstAllowed).questions;
        expect(
          allowed.map(({ answer }) => answer),
          host.output(),
        ).toEqual(["allowed"]);
        expect(host.observed().wakes[before]!.startedAt, host.output()).toBeGreaterThanOrEqual(
          allowed[0]!.at,
        );
        const untilAllowed = starts.askedOf(host.app, firstUnread);
        expect(untilAllowed.questions.length, host.output()).toBeLessThanOrEqual(
          mostQuestions(untilAllowed.sinceTheFirstMs) + oneByTheDeploy,
        );
        const tooSoon = askedTooSoon(untilAllowed.questions);
        expect(tooSoon.length, host.output()).toBeLessThanOrEqual(oneByTheDeploy);
        expect(byTheDeploy, host.output()).toEqual(expect.arrayContaining(tooSoon));
        expect(new Set(starts.asked().map(({ owner }) => owner))).toEqual(
          new Set(["organization:local"]),
        );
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

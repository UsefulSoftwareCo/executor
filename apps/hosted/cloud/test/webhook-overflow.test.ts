import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import {
  app,
  callback,
  other,
  overflowingApp,
  overflowLimits,
  savedDeliveriesUrl as saved,
} from "../testing/overflowing-deliveries.ts";
import declarations from "./webhook-overflow.verifies.ts";

const day = 24 * 60 * 60_000;

tests(declarations, {
  "a-refused-delivery-is-saved-and-handled-once": property({}, () =>
    Effect.gen(function* () {
      const body = '{"title":"naïve ☂"}';
      const cloud = yield* overflowingApp(({ nth }) => (nth === 0 ? "refused" : 204));
      const answer = yield* cloud.send({ body });
      expect(answer.status).toBe(202);
      expect(answer.body).toContain("saved this delivery");
      expect((yield* cloud.send({ body })).status).toBe(202);
      expect(cloud.calls).toHaveLength(1);
      expect((yield* cloud.send({ id: "two", body })).status).toBe(204);
      yield* cloud.ring;
      const [refused, direct, replayed, ...more] = cloud.calls;
      expect(more).toEqual([]);
      expect(replayed?.body).toBe(refused?.body);
      expect(new URL(replayed?.url ?? "").search).toBe("?a=1");
      const { "content-length": _, ...headers } = direct?.headers ?? {};
      expect(replayed?.headers).toEqual({ ...headers, "x-github-delivery": "one" });
      expect(yield* cloud.report).toMatchObject({ waiting: 0, handled: 1, failed: 0 });
      yield* cloud.ring;
      expect(cloud.calls).toHaveLength(3);

      const two = yield* overflowingApp(({ nth, url }) =>
        nth < 2 ? "refused" : url.includes(app) && !url.includes(other) ? 204 : 500,
      );
      yield* two.send();
      yield* two.send({ url: callback(other) });
      expect((yield* two.reports).map(({ waiting }) => waiting)).toEqual([1, 1]);
      yield* two.ringUntilSent;
      expect(yield* two.reports).toMatchObject([
        { subscription: `whk_${app}`, handled: 1, failed: 0 },
        { subscription: `whk_${other}`, handled: 0, failed: 1 },
      ]);

      const again = yield* overflowingApp(({ nth }) => (nth === 0 ? "refused" : 500));
      expect((yield* again.send({ id: "same" })).status).toBe(202);
      expect((yield* again.send({ id: "same" })).status).toBe(202);
      expect(yield* again.report).toMatchObject({ waiting: 1 });
      yield* again.ring;
      expect(yield* again.report).toMatchObject({ waiting: 0, handled: 0, failed: 1 });
      yield* again.ring;
      expect(again.calls).toHaveLength(2);
    }).pipe(Effect.scoped),
  ),
  "an-unclear-replay-never-runs-again": property({}, () =>
    Effect.gen(function* () {
      const failing = yield* overflowingApp(({ nth }) => (nth === 0 ? "refused" : "unclear"));
      yield* failing.send();
      yield* failing.ring;
      expect(yield* failing.report).toMatchObject({ waiting: 0, failed: 1 });
      yield* failing.ring;
      expect(failing.calls).toHaveLength(2);

      const lost = yield* overflowingApp(({ nth }) => (nth === 0 ? "refused" : 204));
      yield* lost.send();
      lost.replies.lost = 1;
      yield* lost.ring;
      expect(yield* lost.report).toMatchObject({ waiting: 0, handled: 0, unclear: 1 });
      yield* lost.ring;
      expect(lost.calls).toHaveLength(2);

      const stopped = yield* overflowingApp(({ nth }) => (nth === 0 ? "refused" : 204));
      yield* stopped.send();
      stopped.interruptWhileSending();
      stopped.restart();
      yield* stopped.ring;
      expect(stopped.calls).toHaveLength(1);
      expect(yield* stopped.report).toMatchObject({ waiting: 0, unclear: 1 });

      const unsure = yield* overflowingApp(() => "refused", {}, "loses");
      const answer = yield* unsure.send();
      expect(answer.status).toBe(504);
      expect(answer.body).toContain("Check the app before you redeliver");
      expect(unsure.triedAgain).toEqual([]);
    }).pipe(Effect.scoped),
  ),
  "a-busy-app-gets-saved-deliveries-slowly": property({}, () =>
    Effect.gen(function* () {
      const burst = 23;
      const cloud = yield* overflowingApp(({ nth }) => (nth < burst + 6 ? "refused" : 204));
      for (const n of Array(burst).keys()) yield* cloud.send({ id: `d${n}`, body: `{"n":${n}}` });
      const rang = yield* cloud.ringUntilSent;
      expect(cloud.running.most).toBe(overflowLimits.atOnce);
      const after = cloud.calls.slice(burst);
      const perSecond = new Map<number, number>();
      for (const { at } of after) perSecond.set(at, (perSecond.get(at) ?? 0) + 1);
      expect(Math.max(...perSecond.values())).toBeLessThanOrEqual(overflowLimits.perSecond);
      const waits = rang.slice(1).map((at, index) => at - (rang[index] ?? at));
      expect(waits.slice(0, 3)).toEqual(overflowLimits.backOffMs.slice(0, 3));
      expect(waits.slice(3).every((wait) => wait === 1_000)).toBe(true);
      expect(yield* cloud.report).toMatchObject({ handled: burst });

      const uneven = yield* overflowingApp(
        ({ nth }) => (nth < 12 ? "refused" : 204),
        {},
        "works",
        (replay) => (replay === 1 ? 950 : 0),
      );
      for (const n of Array(12).keys()) yield* uneven.send({ id: `u${n}` });
      yield* uneven.ringUntilSent;
      const sentAt = uneven.calls.slice(12).map(({ at }) => at);
      expect(sentAt).toHaveLength(12);
      const spans = sentAt.slice(overflowLimits.perSecond).map((at, n) => at - (sentAt[n] ?? at));
      expect(Math.min(...spans)).toBeGreaterThanOrEqual(1_000);

      const order = after.slice(-burst).map(({ body }) => JSON.parse(atob(body)).n);
      expect([...order].sort((left, right) => left - right)).toEqual([...Array(burst).keys()]);
    }).pipe(Effect.scoped),
  ),
  "saved-deliveries-stay-bounded": property({}, () =>
    Effect.gen(function* () {
      const pause = 30 * 60_000;
      const cloud = yield* overflowingApp(() => "refused", { maxSaved: 3, backOffMs: [pause] });
      const answers = [];
      for (const id of ["a", "b", "c", "d"]) answers.push((yield* cloud.send({ id })).status);
      expect(answers).toEqual([202, 202, 202, 299]);
      const large = yield* overflowingApp(() => "refused", { maxSavedBytes: 5_000 });
      expect((yield* large.send({ id: "a", body: "x".repeat(2_000) })).status).toBe(202);
      expect((yield* large.send({ id: "b", body: "x".repeat(2_000) })).status).toBe(299);
      expect(large.triedAgain).toHaveLength(1);

      const slow = yield* overflowingApp(({ nth, letWaitingExpire }) => {
        if (nth < 5) return "refused";
        letWaitingExpire();
        return 204;
      });
      for (const n of Array(5).keys()) yield* slow.send({ id: `s${n}` });
      yield* slow.ringUntilSent;
      expect(slow.calls.length).toBeLessThanOrEqual(5 + overflowLimits.atOnce);
      const { handled, expired } = yield* slow.report;
      expect(expired).toBeGreaterThanOrEqual(3);
      expect(handled + expired).toBe(5);

      const outdated = yield* overflowingApp(({ nth }) => (nth === 0 ? "refused" : 204));
      yield* outdated.send();
      outdated.letWaitingExpire();
      expect((yield* outdated.send()).status).toBe(204);
      yield* outdated.ringUntilSent;
      expect(outdated.calls).toHaveLength(2);

      const uncounted = yield* overflowingApp(() => "refused");
      for (const id of ["a", "b"])
        for (const webhook of [app, other]) yield* uncounted.send({ id, url: callback(webhook) });
      uncounted.letWaitingExpire();
      uncounted.counting.failsAt = 2;
      const firstTry = uncounted.alarm.at;
      expect(Exit.isFailure(yield* Effect.exit(uncounted.ring))).toBe(true);
      uncounted.restart();
      uncounted.alarm.at = firstTry;
      yield* uncounted.ring;
      expect((yield* uncounted.reports).map(({ expired }) => expired)).toEqual([2, 2]);

      const started = yield* cloud.clock.now;
      yield* cloud.ringUntilSent;
      const ended = yield* cloud.clock.now;
      expect(ended - started).toBeGreaterThanOrEqual(day);
      expect(ended - started).toBeLessThanOrEqual(day + pause);
      expect(yield* cloud.report).toMatchObject({ expired: 3, handled: 0 });
      yield* cloud.ringUntilQuiet;
      expect(cloud.alarm.erased).toBe(1);
      expect(cloud.tables()).toBe(0);
      expect((yield* cloud.clock.now) - ended).toBeLessThan(9 * day);
      expect((yield* cloud.send({ id: "later" })).status).toBe(202);
      expect(yield* cloud.report).toMatchObject({ waiting: 1 });
    }).pipe(Effect.scoped),
  ),
  "only-a-refused-github-delivery-is-saved": property({}, () =>
    Effect.gen(function* () {
      const unclear = yield* overflowingApp(() => "unclear");
      expect((yield* unclear.send()).status).toBe(503);
      expect(unclear.calls).toHaveLength(1);
      const answered = yield* overflowingApp(() => 401);
      expect((yield* answered.send()).status).toBe(401);
      const elsewhere = yield* overflowingApp(() => "refused");
      expect(
        (yield* elsewhere.send({ headers: { "user-agent": "Go-http-client/1.1" } })).status,
      ).toBe(299);
      for (const cloud of [unclear, answered, elsewhere]) {
        expect(cloud.alarm.at).toBeNull();
        expect(yield* cloud.report).toMatchObject({ waiting: 0 });
      }
      const closed = yield* overflowingApp(() => "refused", {}, "refuses");
      expect((yield* closed.send()).status).toBe(299);
      expect(closed.triedAgain).toEqual([yield* closed.clock.now]);
      const unknown = "https://executor.test/api/webhooks/bad/whk_1";
      expect((yield* closed.send({ url: unknown })).status).toBe(299);
      const late = yield* overflowingApp(() => "refused");
      const marked = { headers: { "x-executor-late-delivery": "1" } };
      expect((yield* late.send(marked)).status).toBe(299);
      expect(late.calls).toEqual([]);
      expect(late.triedAgain).toEqual([undefined]);
    }).pipe(Effect.scoped),
  ),
  "only-our-own-sealed-deliveries-are-replayed": property({}, () =>
    Effect.gen(function* () {
      const cloud = yield* overflowingApp(({ nth }) => (nth === 0 ? "refused" : 204));
      yield* cloud.send({ body: '{"secret":"umbrella"}', headers: { cookie: "a=b" } });
      const [row] = cloud.stored();
      const bytes = row?.sealed ?? new Uint8Array();
      expect(Buffer.from(bytes).toString("latin1")).not.toMatch(/umbrella|GitHub|sha256=/u);
      expect((yield* cloud.send({ url: saved(app) })).status).toBe(404);
      expect((yield* cloud.send({ url: saved(other), raw: bytes })).status).toBe(404);
      expect((yield* cloud.send({ url: saved("nobody"), raw: bytes })).status).toBe(404);
      const changed = Uint8Array.from(bytes);
      changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
      expect((yield* cloud.send({ url: saved(app), raw: changed })).status).toBe(404);
      expect(cloud.calls).toHaveLength(1);
      expect((yield* cloud.send({ url: saved(app), raw: bytes })).status).toBe(204);
      expect(cloud.calls[1]?.headers).not.toHaveProperty("cookie");
    }).pipe(Effect.scoped),
  ),
});

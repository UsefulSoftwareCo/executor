import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import {
  delivered,
  noClaim,
  refused,
  shortestClaimMs,
  unlinkBoundMs,
  withClaimStore,
} from "../testing/account-event-claims.ts";
import declarations from "./account-event-claims.verifies.ts";

const pending = (claim: string | null) => ({
  state: "pending",
  attempts: 0,
  claim,
  later: false,
  lastError: null,
});

tests(declarations, {
  "stale-result-after-takeover-changes-nothing": property(
    {},
    () =>
      withClaimStore((claims) =>
        Effect.gen(function* () {
          const linked = yield* claims.linkedEvent("user_linked");
          const first = claims.claimOf(yield* claims.start(linked));
          const second = claims.claimOf(yield* claims.start(linked));
          expect(second).not.toBe(first);
          yield* claims.result(linked, delivered, first);
          expect(yield* claims.row(linked)).toEqual(pending(second));
          yield* claims.result(linked, refused, first);
          expect(yield* claims.row(linked)).toEqual(pending(second));
          expect(claims.profiles).toEqual([]);
          yield* claims.result(linked, delivered, second);
          expect(yield* claims.row(linked)).toMatchObject({ state: "delivered", attempts: 1 });
          expect(claims.profiles).toEqual(["acc_claims"]);

          const unlink = yield* claims.unlinkEvent("user_unlink");
          const early = claims.claimOf(yield* claims.start(unlink));
          const late = claims.claimOf(yield* claims.start(unlink));
          expect(late).not.toBe(early);
          yield* claims.result(unlink, delivered, early);
          expect(yield* claims.row(unlink)).toEqual(pending(late));
          expect(yield* claims.links("user_unlink")).toEqual(["unlinking"]);
          yield* claims.result(unlink, delivered, late);
          expect(yield* claims.row(unlink)).toMatchObject({ state: "delivered", attempts: 1 });
          expect(yield* claims.links("user_unlink")).toEqual([]);

          const raced = yield* claims.linkedEvent("user_raced");
          const held = claims.claimOf(yield* claims.start(raced));
          let takeover: unknown;
          claims.duringNextProfile(
            Effect.map(claims.start(raced), (started) => {
              takeover = started;
            }),
          );
          yield* claims.result(raced, delivered, held);
          expect(takeover).toEqual({ deliver: false });
          expect(yield* claims.row(raced)).toMatchObject({
            state: "delivered",
            attempts: 1,
            claim: held,
          });

          yield* Effect.forEach(
            Array.from({ length: 12 }, (_, round) => `user_round_${round}`),
            (user) =>
              Effect.gen(function* () {
                const id = yield* claims.linkedEvent(user);
                const claim = claims.claimOf(yield* claims.start(id));
                const [, started] = yield* Effect.all(
                  [claims.result(id, refused, claim), claims.start(id)],
                  { concurrency: "unbounded" },
                );
                const after = yield* claims.row(id);
                expect(
                  started.deliver
                    ? { state: after.state, attempts: after.attempts, claim: after.claim }
                    : { state: after.state, attempts: after.attempts, later: after.later },
                ).toEqual(
                  started.deliver
                    ? { state: "pending", attempts: 0, claim: started.claim }
                    : { state: "pending", attempts: 1, later: true },
                );
              }),
            { discard: true },
          );
        }),
      ),
    { runs: 1 },
  ),
  "unlink-finalized-with-its-link": property(
    {},
    () =>
      withClaimStore((claims) =>
        Effect.gen(function* () {
          const unlink = yield* claims.unlinkEvent("user_atomic");
          const claim = claims.claimOf(yield* claims.start(unlink));
          yield* claims.sql.unsafe(`create function refuse_link_removal() returns trigger
            language plpgsql as $$ begin raise exception 'link removal refused for this test'; end $$`);
          yield* claims.sql.unsafe(`create trigger refuse_link_removal
            before delete on apps_host_account_links
            for each row execute function refuse_link_removal()`);
          const refusedRemoval = yield* Effect.exit(claims.result(unlink, delivered, claim));
          expect(Exit.isFailure(refusedRemoval)).toBe(true);
          expect(yield* claims.row(unlink)).toEqual(pending(claim));
          expect(yield* claims.links("user_atomic")).toEqual(["unlinking"]);
          yield* claims.sql.unsafe(`drop trigger refuse_link_removal on apps_host_account_links`);
          yield* claims.result(unlink, delivered, claim);
          expect(yield* claims.row(unlink)).toMatchObject({ state: "delivered", attempts: 1 });
          expect(yield* claims.links("user_atomic")).toEqual([]);
        }),
      ),
    { runs: 1 },
  ),
  "start-claims-only-what-it-may-run": property(
    {},
    () =>
      withClaimStore((claims) =>
        Effect.gen(function* () {
          const linked = yield* claims.linkedEvent("user_due");
          yield* claims.sql`update apps_host_account_events
            set next_at = now() + interval '1 minute' where id = ${linked}`;
          expect(yield* claims.start(linked)).toEqual({ deliver: false });
          expect((yield* claims.row(linked)).claim).toBeNull();
          yield* claims.sql`update apps_host_account_events
            set next_at = now() - interval '1 second' where id = ${linked}`;
          const due = yield* claims.start(linked);
          expect(due).toEqual({ deliver: true, claim: expect.any(String) });
          yield* claims.sql`update apps_host_account_events
            set delivering_since = clock_timestamp() + interval '1 hour' where id = ${linked}`;
          const ahead = (yield* claims.row(linked)).claim;
          const past = claims.claimOf(yield* claims.start(linked));
          const step = yield* claims.sql`select
              extract(epoch from ${past}::timestamptz - ${ahead}::timestamptz) * 1000000 as micros`;
          expect(Number(step[0]?.["micros"])).toBe(1);

          const unlink = yield* claims.unlinkEvent("user_bound");
          const fresh = yield* claims.start(unlink);
          expect(fresh).toEqual({
            deliver: true,
            claim: expect.any(String),
            remainingMs: expect.any(Number),
          });
          const freshLeft = fresh.deliver ? (fresh.remainingMs ?? -1) : -1;
          expect(freshLeft).toBeGreaterThan(unlinkBoundMs - 1_000);
          expect(freshLeft).toBeLessThanOrEqual(unlinkBoundMs);
          yield* claims.sql`update apps_host_account_events
            set delivering_since = delivering_since - interval '10 seconds' where id = ${unlink}`;
          const aged = (yield* claims.row(unlink)).claim;
          const takeover = yield* claims.start(unlink);
          const takeoverLeft = takeover.deliver ? (takeover.remainingMs ?? -1) : -1;
          expect(takeoverLeft).toBeGreaterThan(unlinkBoundMs - 11_000);
          expect(takeoverLeft).toBeLessThanOrEqual(unlinkBoundMs - 10_000);
          const kept = yield* claims.sql`select
              extract(epoch from ${claims.claimOf(takeover)}::timestamptz - ${aged}::timestamptz)
                * 1000000 as micros`;
          expect(Number(kept[0]?.["micros"])).toBe(1);

          const nearlyOver = `${unlinkBoundMs - shortestClaimMs + 200} milliseconds`;
          yield* claims.sql`update apps_host_account_events
            set delivering_since = clock_timestamp() - ${nearlyOver}::interval where id = ${unlink}`;
          const before = (yield* claims.row(unlink)).claim;
          expect(yield* claims.start(unlink)).toEqual({ deliver: false });
          expect((yield* claims.row(unlink)).claim).toBe(before);

          const enough = `${unlinkBoundMs - shortestClaimMs - 2_000} milliseconds`;
          yield* claims.sql`update apps_host_account_events
            set delivering_since = clock_timestamp() - ${enough}::interval where id = ${unlink}`;
          const last = yield* claims.start(unlink);
          const lastLeft = last.deliver ? (last.remainingMs ?? -1) : -1;
          expect(lastLeft).toBeGreaterThanOrEqual(shortestClaimMs);
          expect(lastLeft).toBeLessThanOrEqual(shortestClaimMs + 2_000);
        }),
      ),
    { runs: 1 },
  ),
  "unreached-claim-released-only-by-its-holder": property(
    {},
    () =>
      withClaimStore((claims) =>
        Effect.gen(function* () {
          const unlink = yield* claims.unlinkEvent("user_release");
          const held = claims.claimOf(yield* claims.start(unlink));
          expect(yield* claims.release(unlink, noClaim)).toEqual({ released: false });
          expect(yield* claims.row(unlink)).toEqual(pending(held));
          expect(yield* claims.release(unlink, held)).toEqual({ released: true });
          expect(yield* claims.row(unlink)).toEqual(pending(null));
          expect(yield* claims.release(unlink, held)).toEqual({ released: false });
          expect(yield* claims.due).toContain(unlink);
          const first = claims.claimOf(yield* claims.start(unlink));
          const second = claims.claimOf(yield* claims.start(unlink));
          expect(yield* claims.release(unlink, first)).toEqual({ released: false });
          expect(yield* claims.row(unlink)).toEqual(pending(second));
          expect(yield* claims.links("user_release")).toEqual(["unlinking"]);
        }),
      ),
    { runs: 1 },
  ),
});

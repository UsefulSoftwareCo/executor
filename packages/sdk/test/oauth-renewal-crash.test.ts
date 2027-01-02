import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  killDuringDirectFallback,
  renewSteadyTokens,
  renewThroughCrash,
  renewAfterRelayCut,
  renewAfterStalledAnswer,
  renewWithoutRelay,
  renewWithRelayOff,
  renewWithStalledRelayStorage,
  restAfterAnswer,
  restAfterFailure,
  settleEarlierAnswer,
  storeSlowlyWithoutCaller,
} from "../testing/renewal-relay.ts";
import declarations from "./oauth-renewal-crash.verifies.ts";

const killedAt = Schema.Literals(["vendor answering", "answer kept"]);

const survives = ({
  at,
  expired,
  large,
  off,
}: {
  readonly at: typeof killedAt.Type;
  readonly expired: boolean;
  readonly large: boolean;
  readonly off: boolean;
}) =>
  Effect.gen(function* () {
    const { result, requests } = yield* Effect.promise(() =>
      renewThroughCrash(at, expired ? 1 : 3600, large ? 3_000_000 : 0, !off),
    );
    const renewals = expired ? 2 : 1;
    expect(result).toEqual({
      status: "ready",
      access: `access-${renewals}`,
      refresh: `refresh-${renewals}`,
    });
    expect(requests).toEqual(expired ? ["refresh-0", "refresh-1"] : ["refresh-0"]);
  });

tests(declarations, {
  "renewed-sign-in-survives": property(
    { at: killedAt, off: Schema.Boolean },
    ({ at, off }) => survives({ at, expired: false, large: false, off }),
    {
      runs: 1,
      regressions: {
        "killed while the service answers": { at: "vendor answering", off: false },
        "killed before saving the answer": { at: "answer kept", off: false },
        "killed, then found by a server with the relay off": { at: "answer kept", off: true },
      },
    },
  ),
  "expired-answer-is-renewed-again": property(
    { at: killedAt, off: Schema.Boolean },
    ({ at, off }) => survives({ at, expired: true, large: false, off }),
    {
      runs: 1,
      regressions: {
        "found after the renewed token expired": { at: "answer kept", off: false },
      },
    },
  ),
  "large-answer-survives": property(
    { at: killedAt, expired: Schema.Boolean, off: Schema.Boolean },
    ({ at, expired, off }) => survives({ at, expired, large: true, off }),
    {
      runs: 1,
      seed: 2,
      regressions: {
        "killed before saving a large answer": { at: "answer kept", expired: false, off: false },
      },
    },
  ),
  "repeated-tokens-ask-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const { result, requests } = yield* Effect.promise(() => renewSteadyTokens(2));
        expect(result).toMatchObject({ status: "ready", access: "steady" });
        expect(requests).toBe(3);
      }),
    { runs: 1 },
  ),
  "late-settle-keeps-newer-answer": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(settleEarlierAnswer)).toEqual({
          sent: 2,
          replayed: [false, false, true],
          sameAnswer: true,
        });
      }),
    { runs: 1 },
  ),
  "answer-does-not-wait-for-relay-storage": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(renewWithStalledRelayStorage)).toEqual({
          result: { status: "ready", access: "access-1", refresh: "refresh-1" },
          requests: ["refresh-0"],
        });
      }),
    { runs: 1 },
  ),
  "relay-away-renews-directly": property(
    { fault: Schema.Literals(["unreachable", "stalled", "storage stalled"]) },
    ({ fault }) =>
      Effect.gen(function* () {
        const { result, requests, elapsed } = yield* Effect.promise(() => renewWithoutRelay(fault));
        expect(result).toEqual({ status: "ready", access: "access-1", refresh: "refresh-1" });
        expect(requests).toEqual(["refresh-0"]);
        expect(elapsed).toBeLessThan(20_000);
      }),
    {
      runs: 1,
      regressions: {
        unreachable: { fault: "unreachable" },
        slow: { fault: "stalled" },
        "storage stalled": { fault: "storage stalled" },
      },
    },
  ),
  "unknown-outcome-is-not-sent-again": property(
    { off: Schema.Boolean },
    ({ off }) =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(() => renewAfterRelayCut(!off))).toEqual({
          cut: { failed: "OAuthRenewalFailed" },
          away: { failed: "OAuthRenewalFailed" },
          sentMeanwhile: 1,
          back: { status: "ready", access: "access-1", refresh: "refresh-1" },
          requests: ["refresh-0"],
        });
      }),
    { runs: 1, regressions: { "relay on": { off: false }, "relay turned off": { off: true } } },
  ),
  "relay-off-renews-as-before": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(renewWithRelayOff)).toEqual({
          result: { status: "ready", access: "access-1", refresh: "refresh-1" },
          requests: ["refresh-0"],
          relayed: 0,
        });
      }),
    { runs: 1 },
  ),
  "direct-fallback-is-not-marked-relayed": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(killDuringDirectFallback)).toEqual({
          result: { status: "ready", access: "steady", refresh: "refresh-0" },
          requests: 2,
        });
      }),
    { runs: 1 },
  ),
  "stalled-answer-ends": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(renewAfterStalledAnswer)).toEqual({
          stalled: "failed",
          next: "answered",
          sent: 2,
        });
      }),
    { runs: 1 },
  ),
  "answered-relay-holds-no-timer": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(restAfterAnswer)).toEqual({
          timers: 0,
          sameInstance: false,
          replayed: [false, true],
          sameAnswer: true,
          sent: 1,
        });
      }),
    { runs: 1 },
  ),
  "failed-relay-holds-no-timer": property(
    { hangsUp: Schema.Literals(["before answering", "partway"]) },
    ({ hangsUp }) =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(() => restAfterFailure(hangsUp))).toEqual({
          cut: "failed",
          timers: 0,
          next: "answered",
          sent: 2,
        });
      }),
    {
      runs: 1,
      regressions: {
        "before answering": { hangsUp: "before answering" },
        partway: { hangsUp: "partway" },
      },
    },
  ),
  // external: this proves that our relay asks to be kept until its answer is stored. That Cloudflare
  // then keeps it past 10 idle seconds is the platform's promise, which no test here checks.
  "slowly-stored-answer-survives": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(storeSlowlyWithoutCaller)).toEqual({
          idleLeft: true,
          replayed: true,
          sent: 1,
        });
      }),
    { runs: 1 },
  ),
});

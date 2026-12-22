import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  killDuringDirectFallback,
  renewSteadyTokens,
  renewThroughCrash,
  renewAfterRelayCut,
  renewWithoutRelay,
  renewWithRelayOff,
  renewWithStalledRelayStorage,
  settleEarlierAnswer,
} from "../testing/renewal-relay.ts";
import declarations from "./oauth-renewal-crash.verifies.ts";

tests(declarations, {
  "renewed-sign-in-survives": property(
    {
      at: Schema.Literals(["vendor answering", "answer kept"]),
      expired: Schema.Boolean,
      large: Schema.Boolean,
      off: Schema.Boolean,
    },
    ({ at, expired, large, off }) =>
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
      }),
    {
      runs: 1,
      regressions: {
        "killed while the service answers": {
          at: "vendor answering",
          expired: false,
          large: false,
          off: false,
        },
        "killed before saving the answer": {
          at: "answer kept",
          expired: false,
          large: false,
          off: false,
        },
        "killed before saving a large answer": {
          at: "answer kept",
          expired: false,
          large: true,
          off: false,
        },
        "killed, then found by a server with the relay off": {
          at: "answer kept",
          expired: false,
          large: false,
          off: true,
        },
        "found after the renewed token expired": {
          at: "answer kept",
          expired: true,
          large: false,
          off: false,
        },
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
});

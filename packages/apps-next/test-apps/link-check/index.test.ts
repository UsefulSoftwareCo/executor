import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Exit } from "effect";
import { app, linkedIds } from "./index.ts";

const start = Testing.make(app, {
  tokens: { "service:u1": "good-1", "service:u2": "bad-2", "service:u3": "limited-3" },
});

it.effect(
  "link refuses an account its check calls unauthorized, runs no hook, and leaves it unlinked",
  () =>
    Effect.gen(function* () {
      linkedIds.length = 0;
      const test = yield* start;
      const refused = yield* Effect.exit(test.link("service:u2"));
      expect(Exit.isFailure(refused)).toBe(true);
      expect(Exit.isFailure(refused) ? JSON.stringify(refused.cause) : "").toContain(
        "AccountCheckRefused",
      );
      expect(linkedIds, "no link hook ran for the refused account").toEqual([]);
      expect(
        Exit.isFailure(yield* Effect.exit(test.unlink("service:u2"))),
        "the refused account was not left linked",
      ).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "link returns the check's verdict: a passing check's identity, and a warning that still links",
  () =>
    Effect.gen(function* () {
      linkedIds.length = 0;
      const test = yield* start;
      expect(yield* test.link("service:u1")).toEqual({
        status: "ok",
        info: { externalId: "ext-good-1" },
      });
      expect(yield* test.link("service:u3")).toEqual({
        status: "failed",
        kind: "rate_limited",
        message: "Try again in a minute.",
      });
      expect(linkedIds, "both linked accounts ran their link hook").toEqual(["ext-good-1", "none"]);
    }).pipe(Effect.scoped),
);

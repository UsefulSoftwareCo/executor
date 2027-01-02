import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import { endPlans } from "../src/implementation/ending-plans.ts";
import declarations from "./ending-plans.verifies.ts";

const Paid = Schema.Struct({
  current: Schema.Literals(["active", "trialing", "past_due", "expired"]),
  scheduled: Schema.Boolean,
  returns: Schema.Literals(["never", "before-the-list", "before-the-check", "before-the-end"]),
});

const billing = ({ current, scheduled, returns }: typeof Paid.Type, named = true) => {
  const plan = (id: string, planId: string, status: string) => ({
    ...(named ? { id } : {}),
    planId,
    status,
  });
  let removed = true;
  let live = [
    plan("free", "free", "active"),
    plan("old", "team", current),
    ...(scheduled ? [plan("next", "team", "scheduled")] : []),
  ];
  const returning = (moment: typeof returns) =>
    Effect.sync(() => {
      if (returns !== moment || !removed) return;
      removed = false;
      live = [...live.filter(({ id }) => id !== "old"), plan("bought", "team", "active")];
    });
  return Effect.gen(function* () {
    const ended = yield* endPlans({
      free: "free",
      list: Effect.andThen(
        returning("before-the-list"),
        Effect.sync(() => live),
      ),
      onlyIf: Effect.andThen(
        returning("before-the-check"),
        Effect.sync(() => removed),
      ),
      end: ({ planId, subscriptionId }) =>
        Effect.gen(function* () {
          yield* returning("before-the-end");
          const target = live.find((held) =>
            subscriptionId === undefined ? held.planId === planId : held.id === subscriptionId,
          );
          if (target === undefined) return yield* Effect.fail("404");
          live = live.filter(
            (held) =>
              held !== target && (target.status === "scheduled" || held.status !== "scheduled"),
          );
        }),
    }).pipe(Effect.exit);
    return { live: live.map(({ id, planId }) => id ?? planId), ended };
  });
};

tests(declarations, {
  "only-the-listed-plans-end": property(
    { paid: Paid },
    ({ paid }) =>
      Effect.gen(function* () {
        const { live, ended } = yield* billing(paid);
        const kept = paid.current === "expired" ? ["free", "old"] : ["free"];
        if (paid.returns === "never") {
          expect(live).toEqual(kept);
          expect(Exit.isSuccess(ended)).toBe(true);
        } else expect(live).toContain("free");
        expect(live.includes("bought")).toBe(
          paid.returns !== "never" &&
            (paid.returns !== "before-the-end" || paid.scheduled || paid.current !== "expired"),
        );
        const unnamed = yield* billing({ ...paid, current: "active", returns: "never" }, false);
        expect(Exit.isFailure(unnamed.ended)).toBe(true);
        expect(unnamed.live).toEqual(["free", "team", ...(paid.scheduled ? ["team"] : [])]);
      }),
    { runs: 60 },
  ),
});

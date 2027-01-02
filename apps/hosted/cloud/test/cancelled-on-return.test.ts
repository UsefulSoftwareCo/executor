import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { cancelling } from "../testing/cancelled-on-return.ts";
import declarations from "./cancelled-on-return.verifies.ts";

const Cancellation = Schema.Struct({
  plans: Schema.Literals([0, 1, 2]),
  failsAt: Schema.Literals([0, 1, 2]),
  after: Schema.Literals(["removed", "returned", "unread"]),
});

const report =
  "Plans of billing customer cus_back may have been cancelled while organization org_back may have been restored";

tests(declarations, {
  "a-return-during-a-cancellation-is-reported": property(
    { cancellation: Cancellation },
    ({ cancellation }) =>
      Effect.gen(function* () {
        for (const shown of [
          { plans: 2, failsAt: 2, after: "returned" } as const,
          { plans: 1, failsAt: 0, after: "unread" } as const,
          cancellation,
        ])
          expect(yield* cancelling(shown)).toEqual({
            reports: shown.plans > 0 && shown.after !== "removed" ? [report] : [],
            ended: [shown.failsAt === 0 || shown.failsAt > shown.plans],
          });
      }),
    { runs: 30 },
  ),
});

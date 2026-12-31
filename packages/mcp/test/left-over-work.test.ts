import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { answersWhileCallsLeaveWork } from "../testing/left-over-work.ts";
import declarations from "./left-over-work.verifies.ts";

tests(declarations, {
  "holds-back-no-answer": property(
    {
      reads: Schema.Literals([0, 1, 3]),
      tool: Schema.Literals(["call", "execute"]),
    },
    ({ reads, tool }) =>
      Effect.gen(function* () {
        expect(yield* answersWhileCallsLeaveWork(reads, tool)).toEqual({
          askedFirst: true,
          working: tool === "call" ? 1 : reads + 1,
          asksApproval: true,
          resumedFirst: true,
          saved: true,
        });
      }),
    {
      runs: 6,
      regressions: {
        "one call": { reads: 0, tool: "call" },
        "a program that read first": { reads: 3, tool: "execute" },
      },
    },
  ),
});

import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { listsWith } from "../testing/long-lists.ts";
import declarations from "./long-lists.verifies.ts";

const many = 131;

tests(declarations, {
  "every-approval-and-agent-is-listed": property(
    {},
    () =>
      Effect.gen(function* () {
        const { approvals, agents, again } = yield* listsWith(many);
        expect(approvals).toHaveLength(many);
        expect(new Set(agents).size).toBe(many);
        expect(again).toEqual(agents);
      }),
    { runs: 1 },
  ),
});

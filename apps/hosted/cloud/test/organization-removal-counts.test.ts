import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { removalCounts } from "../testing/organization-removal-counts.ts";
import declarations from "./organization-removal-counts.verifies.ts";

const Saved = Schema.Struct({
  status: Schema.Literals(["held", "erasing", "running", "done"]),
  age: Schema.Literals(["known", "overdue", "recent", "early"]),
});

tests(declarations, {
  "overdue-removals-are-counted": property(
    { others: Schema.Array(Saved).check(Schema.isMaxLength(8)) },
    ({ others }) =>
      Effect.gen(function* () {
        const saved = [
          { status: "running", age: "known" } as const,
          { status: "running", age: "overdue" } as const,
          { status: "running", age: "recent" } as const,
          { status: "erasing", age: "overdue" } as const,
          { status: "erasing", age: "recent" } as const,
          { status: "held", age: "overdue" } as const,
          { status: "held", age: "recent" } as const,
          ...others,
        ];
        const running = saved.flatMap(({ status, age }, index) =>
          status !== "done"
            ? [
                {
                  status,
                  age: status !== "running" && age === "known" ? "overdue" : age,
                  id: `org_${index}`,
                },
              ]
            : [],
        );
        for (const countable of [true, false]) {
          const counted = (age: string, held = false) =>
            countable
              ? running.filter(
                  (removal) => removal.age === age && (removal.status === "held") === held,
                ).length
              : undefined;
          const { waiting: _, ...overdue } = yield* removalCounts(saved, countable);
          expect(overdue).toEqual({
            succeeded: true,
            started: running.map(({ id }) => id).toSorted(),
            added: counted("overdue"),
            known: counted("known"),
            held: counted("overdue", true),
          });
        }
      }),
    { runs: 3 },
  ),
  "waiting-removals-are-counted": property(
    { saved: Schema.Array(Saved).check(Schema.isMaxLength(8)) },
    ({ saved }) =>
      Effect.gen(function* () {
        const removals = [
          { status: "held", age: "early" } as const,
          { status: "held", age: "recent" } as const,
          { status: "erasing", age: "recent" } as const,
          { status: "erasing", age: "overdue" } as const,
          ...saved,
        ];
        const counted = (status: string) =>
          removals.filter((removal) => removal.status === status).length;
        expect((yield* removalCounts(removals, true)).waiting).toEqual({
          held: counted("held"),
          erasing: counted("erasing"),
        });
        expect((yield* removalCounts(removals, false)).waiting).toEqual({
          held: undefined,
          erasing: undefined,
        });
      }),
    { runs: 3 },
  ),
});

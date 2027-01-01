import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { removalRestarts } from "../testing/organization-removal-restarts.ts";
import declarations from "./organization-removal-restarts.verifies.ts";

const Saved = Schema.Struct({
  instance: Schema.Literals(["restartable", "earlier"]),
  run: Schema.Literals(["errored", "running", "terminated", "complete", "missing"]),
  status: Schema.Literals(["held", "erasing", "running", "done"]),
  minutesAgo: Schema.Literals([5, 90, 60_000]),
});

const failed = { run: "errored", status: "running", minutesAgo: 60_000 } as const;

tests(declarations, {
  "only-failed-restartable-removals": property(
    { others: Schema.Array(Saved).check(Schema.isMaxLength(8)) },
    ({ others }) =>
      Effect.gen(function* () {
        const saved = [
          { ...failed, instance: "earlier" as const },
          { ...failed, instance: "restartable" as const },
          { ...failed, instance: "earlier" as const, status: "held" as const },
          { ...failed, instance: "restartable" as const, status: "erasing" as const },
          {
            ...failed,
            instance: "restartable" as const,
            status: "erasing" as const,
            minutesAgo: 5 as const,
          },
          ...others,
        ];
        expect(yield* removalRestarts(saved)).toEqual(
          saved.flatMap((removal, index) =>
            (removal.status === "held" ||
              ((removal.status === "running" || removal.status === "erasing") &&
                removal.instance === "restartable")) &&
            removal.run === "errored" &&
            removal.minutesAgo > 60
              ? [index]
              : [],
          ),
        );
      }),
    { runs: 5 },
  ),
});

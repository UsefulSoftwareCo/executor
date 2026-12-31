import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { type DataOutcome, privateText } from "../testing/data-failure-cases.ts";
import { dataFailures } from "../testing/data-failures-workerd.ts";
import declarations from "./data-failures.verifies.ts";

const caller = JSON.stringify({ _tag: "RuntimeProtocolFailed", reason: "data" });
const plainFailure = JSON.stringify({ _tag: "AppDatabaseError", reason: "storage" });
const recorded = ({ runner }: DataOutcome) =>
  Object.fromEntries(
    runner
      .flatMap(({ attributes }) => Object.entries(attributes))
      .filter(([name]) => name.startsWith("executor.runtime.") && !name.endsWith(".mode")),
  );
const unrecognized = {
  "executor.runtime.failure": "data",
  "executor.runtime.data_failure": "unrecognized",
  "executor.runtime.cause":
    "The app's data facet failed for a reason the runtime did not recognize",
};
const outcomes = Effect.map(Effect.promise(dataFailures), (run) => ({
  ...run,
  of: (app: DataOutcome["app"]) => {
    const found = run.outcomes.find((outcome) => outcome.app === app);
    if (found === undefined) throw new Error(`no outcome for ${app}`);
    return found;
  },
}));

tests(declarations, {
  "a-failed-call-records-its-kind": property(
    {},
    () =>
      Effect.gen(function* () {
        const { of } = yield* outcomes;
        expect(of("healthy")).toMatchObject({ answered: true, caller: "" });
        expect(recorded(of("healthy"))).toEqual({});
        expect(recorded(of("throws-in-a-call"))).toEqual(unrecognized);
        expect(recorded(of("throws-while-loading"))).toEqual(unrecognized);
        expect(recorded(of("names-a-platform-failure"))).toEqual({
          "executor.runtime.failure": "data",
          "executor.runtime.data_failure": "disconnected",
          "executor.runtime.cause": "The connection to the app's data facet was lost",
        });
        expect(recorded(of("answers-too-much"))).toEqual({
          "executor.runtime.failure": "data",
          "executor.runtime.data_failure": "too-large",
          "executor.runtime.cause":
            "A value crossing Workers RPC for the app's data facet exceeded its size limit",
        });
        for (const app of [
          "throws-in-a-call",
          "throws-while-loading",
          "names-a-platform-failure",
          "answers-too-much",
        ] as const)
          expect(of(app)).toMatchObject({ answered: false, caller });
      }),
    { runs: 1 },
  ),
  "app-text-stays-inside": property(
    {},
    () =>
      Effect.gen(function* () {
        const { outcomes: all, logged } = yield* outcomes;
        expect(all.flatMap(({ supervisor }) => supervisor).length).toBeGreaterThan(0);
        expect(all.filter((outcome) => JSON.stringify(outcome).includes(privateText))).toEqual([]);
        expect(logged.join("\n")).toContain("logs are read");
        expect(logged.join("\n")).not.toContain(privateText);
      }),
    { runs: 1 },
  ),
  "releases-read-each-other": property(
    {},
    () =>
      Effect.gen(function* () {
        const { of } = yield* outcomes;
        expect(of("older-supervisor").caller).toBe(caller);
        expect(recorded(of("older-supervisor"))).toEqual({
          "executor.runtime.failure": "data",
          "executor.runtime.cause": plainFailure,
        });
        expect(of("later-supervisor").caller).toBe(caller);
        expect(recorded(of("later-supervisor"))).toEqual(unrecognized);
        for (const app of ["throws-in-a-call", "answers-too-much"] as const)
          expect(of(app).olderRunnerReads).toBe(plainFailure);
      }),
    { runs: 1 },
  ),
});

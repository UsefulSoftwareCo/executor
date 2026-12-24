import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { recordConfigReads } from "../src/implementation/surface/config-recorder.ts";
import declarations from "./config-recorder.verifies.ts";

tests(declarations, {
  "environment-copies-are-not-reads": property(
    {},
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => process.env),
        () =>
          Effect.sync(() => {
            const recorder = recordConfigReads("/repo", {
              EXECUTOR_PORT: "4312",
              HOME: "/home/executor",
              PATH: "/usr/bin",
            });
            const spread = { ...process.env };
            const entries = Object.entries(process.env);
            const assigned = Object.assign({}, process.env);
            expect(spread).toEqual(assigned);
            expect(entries).toHaveLength(3);
            expect(recorder.reads()).toEqual([]);
            expect(process.env["EXECUTOR_PORT"]).toBe("4312");
            expect("PATH" in process.env).toBe(true);
            expect(recorder.reads().map(({ key, via }) => `${via} ${key}`)).toEqual([
              "process-env EXECUTOR_PORT",
              "process-env PATH",
            ]);
          }),
        (original) =>
          Effect.sync(() => {
            process.env = original;
          }),
      ),
    { runs: 1 },
  ),
});

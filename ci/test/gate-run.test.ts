import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  canReuseKnownResult,
  shouldRecordKnownResult,
  type KnownResult,
  type StepDefinition,
  type TestSummary,
} from "../src/contracts/gate.ts";
import declarations from "./gate-run.verifies.ts";

const testStep = { id: "test" } as StepDefinition;
const summary = (patch: Partial<TestSummary>): TestSummary => ({
  seed: 1,
  timeZone: "UTC",
  locale: "C.UTF-8",
  passed: 0,
  failed: 1,
  breaches: [],
  unhandledErrors: [],
  files: [{ file: "suite.test.ts", tests: 1, passed: 0, failed: 1, durationMs: 1 }],
  failures: [],
  replay: "bun run test",
  ...patch,
});
const known = (tests: TestSummary, outcome: "passed" | "failed" = "failed"): KnownResult => ({
  schema: "executor-gate-known/v1",
  step: testStep.id,
  key: "key",
  outcome,
  durationMs: 1,
  commit: "a".repeat(40),
  recordedAt: "2026-12-23T00:00:00Z",
  tests,
});

tests(declarations, {
  "crashed-tests-are-not-recorded-or-reused": property({}, () =>
    Effect.sync(() => {
      const crashed = summary({
        failed: 178,
        unhandledErrors: ["StartupFailed: Local startup failed at composition"],
        files: [{ file: "suite.test.ts", tests: 178, passed: 0, failed: 0, durationMs: 1 }],
      });
      expect(canReuseKnownResult(testStep, known(crashed))).toBe(false);
      expect(shouldRecordKnownResult(testStep, true, crashed)).toBe(false);
    }),
  ),
  "real-failures-stay-reused": property({}, () =>
    Effect.sync(() => {
      const failed = summary({ failed: 1 });
      expect(canReuseKnownResult(testStep, known(failed))).toBe(true);
      expect(shouldRecordKnownResult(testStep, true, failed)).toBe(true);
    }),
  ),
  "passes-stay-reused": property({}, () =>
    Effect.sync(() => {
      const passed = summary({
        passed: 1,
        failed: 0,
        files: [{ file: "suite.test.ts", tests: 1, passed: 1, failed: 0, durationMs: 1 }],
      });
      expect(canReuseKnownResult(testStep, known(passed, "passed"))).toBe(true);
      expect(shouldRecordKnownResult(testStep, true, passed)).toBe(true);
    }),
  ),
});

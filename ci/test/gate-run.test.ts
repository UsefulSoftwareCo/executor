import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import {
  StepId,
  canReuseKnownResult,
  shouldRecordKnownResult,
  type KnownResult,
  type StepDefinition,
  type TestSummary,
} from "../src/contracts/gate.ts";
import { makeKnownStore } from "../src/implementation/gate/known.ts";
import { runSteps } from "../src/implementation/gate/run.ts";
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

const stepId = Schema.decodeSync(StepId);
const producer = (id: string, needs: ReadonlyArray<string>): StepDefinition => ({
  id: stepId(id),
  title: id,
  group: "tests",
  run: `${needs.map((need) => `test -f ${need}.out && `).join("")}echo ${id} > ${id}.out`,
  reproduce: id,
  needs: needs.map((need) => stepId(need)),
  fineInputs: { kind: "tree" },
});
const install = producer("install", []);
const build = producer("build", ["install"]);
const suite = producer("suite", ["build"]);
const other = producer("other", []);

const onFreshMachine = (record: string, steps: ReadonlyArray<StepDefinition>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "gate-run-machine-" });
    const ran = yield* runSteps({
      root,
      outDirectory: path.join(root, "gate"),
      steps,
      known: yield* makeKnownStore(record),
      tree: "0".repeat(40),
      commit: "a".repeat(40),
      runUrl: undefined,
      platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 1 },
      graph: { directories: [], closure: () => [] },
      testRoots: [],
      startedAt: 0,
    });
    return Object.fromEntries(ran.steps.map((step) => [step.id, step.outcome]));
  }).pipe(Effect.scoped);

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
  "timeouts-run-again": property(
    { others: Schema.Literals(["none", "a wrong result", "a breach"]) },
    ({ others }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const record = yield* fs.makeTempDirectoryScoped({ prefix: "gate-run-record-" });
        const passesNow = path.join(record, "passes-now");
        const failed = (name: string, message: string) => ({
          file: "suite.test.ts",
          name,
          state: "failed",
          durationMs: 1,
          errors: [message],
        });
        const run = {
          seed: 1,
          timeZone: "UTC",
          locale: "C.UTF-8",
          breaches: others === "a breach" ? ["a test reached the network"] : [],
          unhandledErrors: [],
          tests: [
            ...Array.from({ length: 21 }, (_, position) =>
              failed(
                `slow ${position}`,
                "Test timed out in 300000ms.\nIf this is long-running, say so.",
              ),
            ),
            ...(others === "a wrong result" ? [failed("wrong", "expected 1 to be 2")] : []),
          ],
          modulesFailed: [],
        };
        const results = path.join(record, "run.json");
        yield* fs.writeFileString(results, JSON.stringify(run));
        const slow: StepDefinition = {
          ...suite,
          id: testStep.id,
          run: `test -f build.out && { test -f ${passesNow} || { mkdir -p "$LAB_RESULTS_DIR" && cp ${results} "$LAB_RESULTS_DIR/run.json" && exit 1; }; }`,
        };
        const steps = [install, build, slow, other];
        const first = { install: "passed", build: "passed", test: "failed", other: "passed" };
        expect(yield* onFreshMachine(record, steps)).toEqual(first);
        const reused = { install: "reused", build: "reused", test: "reused", other: "reused" };
        const again = { ...first, other: "reused" };
        const decided = others !== "none";
        expect(yield* onFreshMachine(record, steps)).toEqual(decided ? reused : again);
        yield* fs.writeFileString(passesNow, "");
        expect(yield* onFreshMachine(record, steps)).toEqual(
          decided ? reused : { ...again, test: "passed" },
        );
        expect(yield* onFreshMachine(record, steps)).toEqual(reused);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    {
      runs: 1,
      regressions: {
        "only timeouts": { others: "none" },
        "a wrong result beside it": { others: "a wrong result" },
        "a breach beside it": { others: "a breach" },
      },
    },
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
  "a-build-runs-again-when-a-step-needs-its-files": property(
    { finishedBeforeCancel: Schema.Literals([1, 2]) },
    ({ finishedBeforeCancel }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const record = yield* fs.makeTempDirectoryScoped({ prefix: "gate-run-record-" });
        const finished = [install, build].slice(0, finishedBeforeCancel);
        yield* onFreshMachine(record, [...finished, other]);
        const everyStep = [install, build, suite, other];
        expect(yield* onFreshMachine(record, everyStep)).toEqual({
          install: "passed",
          build: "passed",
          suite: "passed",
          other: "reused",
        });
        expect(yield* onFreshMachine(record, everyStep)).toEqual({
          install: "reused",
          build: "reused",
          suite: "reused",
          other: "reused",
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 4 },
  ),
});

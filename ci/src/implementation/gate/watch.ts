import type { KnownResult, StepResult, TestSummary } from "../../contracts/gate.ts";
import { flakyTests } from "../../contracts/requirements.ts";

export const flakeEventVersion = "executor-flake-event/v1";

export type TestDisagreement = {
  readonly file: string;
  readonly name: string;
  readonly recorded: "passed" | "failed";
  readonly observed: "passed" | "failed";
};

export type FlakeEvent = {
  readonly schema: typeof flakeEventVersion;
  readonly requirement: typeof flakyTests.id;
  readonly commit: string;
  readonly tree: string;
  readonly step: string;
  readonly key: string;
  readonly recorded: {
    readonly outcome: "passed" | "failed";
    readonly commit: string;
    readonly runUrl?: string;
    readonly recordedAt: string;
    readonly seed?: number;
  };
  readonly observed: {
    readonly outcome: "passed" | "failed";
    readonly runUrl?: string;
    readonly observedAt: string;
    readonly seed?: number;
  };
  readonly tests: ReadonlyArray<TestDisagreement>;
  readonly replay: string;
};

const failedTests = (summary: TestSummary | undefined) =>
  new Set((summary?.failures ?? []).map((failure) => `${failure.file}\u0000${failure.name}`));

export const testDisagreements = (
  recorded: TestSummary | undefined,
  observed: TestSummary | undefined,
): ReadonlyArray<TestDisagreement> => {
  if (recorded === undefined || observed === undefined) return [];
  const before = failedTests(recorded);
  const after = failedTests(observed);
  const split = (entry: string) => {
    const [file, name] = entry.split("\u0000");
    return { file: file!, name: name! };
  };
  return [
    ...[...before]
      .filter((entry) => !after.has(entry))
      .map((entry) => ({
        ...split(entry),
        recorded: "failed" as const,
        observed: "passed" as const,
      })),
    ...[...after]
      .filter((entry) => !before.has(entry))
      .map((entry) => ({
        ...split(entry),
        recorded: "passed" as const,
        observed: "failed" as const,
      })),
  ].toSorted((left, right) =>
    `${left.file} ${left.name}`.localeCompare(`${right.file} ${right.name}`),
  );
};

export const flakeEventOf = (input: {
  readonly commit: string;
  readonly tree: string;
  readonly step: StepResult;
  readonly observedTests: TestSummary | undefined;
  readonly recorded: KnownResult;
  readonly runUrl: string | undefined;
  readonly observedAt: string;
}): FlakeEvent | undefined => {
  if (input.step.outcome !== "passed" && input.step.outcome !== "failed") return undefined;
  const tests = testDisagreements(input.recorded.tests, input.observedTests);
  if (input.recorded.outcome === input.step.outcome && tests.length === 0) return undefined;
  return {
    schema: flakeEventVersion,
    requirement: flakyTests.id,
    commit: input.commit,
    tree: input.tree,
    step: input.step.id,
    key: input.step.inputs.key,
    recorded: {
      outcome: input.recorded.outcome,
      commit: input.recorded.commit,
      ...(input.recorded.runUrl === undefined ? {} : { runUrl: input.recorded.runUrl }),
      recordedAt: input.recorded.recordedAt,
      ...(input.recorded.tests === undefined ? {} : { seed: input.recorded.tests.seed }),
    },
    observed: {
      outcome: input.step.outcome,
      ...(input.runUrl === undefined ? {} : { runUrl: input.runUrl }),
      observedAt: input.observedAt,
      ...(input.observedTests === undefined ? {} : { seed: input.observedTests.seed }),
    },
    tests,
    replay: input.observedTests?.replay ?? input.step.reproduce,
  };
};

export const renderFlakeEvent = (event: FlakeEvent) =>
  [
    `✗ ${event.step} gave two answers for tree ${event.tree.slice(0, 10)}: ${event.recorded.outcome} at ${event.recorded.commit.slice(0, 10)} (${event.recorded.recordedAt}), ${event.observed.outcome} now`,
    ...event.tests.map(
      (test) => `  ${test.file} › ${test.name}: ${test.recorded} then ${test.observed}`,
    ),
    `  recorded run: ${event.recorded.runUrl ?? "unknown"}`,
    `  replay: ${event.replay}`,
  ].join("\n");

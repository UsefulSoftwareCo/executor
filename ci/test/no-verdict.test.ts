import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Schema } from "effect";
import type { GateReport, JourneySideRun, Timeline } from "../src/contracts/gate.ts";
import { mergeReports } from "../src/implementation/gate/commands.ts";
import { journeyStepResult } from "../src/implementation/gate/journeys.ts";
import { noVerdictMessage, noVerdictOf } from "../src/implementation/gate/no-verdict.ts";
import {
  productFailureOf,
  withTestResults,
  withWorkerDeaths,
} from "../src/implementation/gate/machine-results.ts";
import { workerDeathWatch } from "../../lab/src/contracts/worker-death.ts";
import { failuresTail, summarizeTests } from "../src/implementation/gate/tests.ts";
import { gateSteps, hostedStepId } from "../src/implementation/gate/steps.ts";
import { artifactsToDownload } from "../src/implementation/gate/run-artifacts.ts";
import declarations from "./no-verdict.verifies.ts";

const Fate = Schema.Literals([
  "reported",
  "failed in setup",
  "failed in its command",
  "cancelled in setup",
  "no job",
]);
const kinds = [
  { prefix: "checks", name: "checks", command: "Gate steps" },
  { prefix: "tests", name: "tests", command: "Gate steps" },
  { prefix: "hosted", name: "hosted", command: "Hosted tests" },
  { prefix: "apps-next", name: "apps-next", command: "Apps 2 tests" },
  { prefix: "journeys after 3", name: "journeys after 3 self-host", command: "Journeys" },
  { prefix: "journeys after 12", name: "journeys after 12 local", command: "Journeys" },
] as const;

const at = "2026-11-26T19:42:46Z";
const jobOf = (kind: (typeof kinds)[number], fate: typeof Fate.Type, index: number) => {
  const setupFails = fate === "failed in setup" || fate === "cancelled in setup";
  return {
    id: 1000 + index,
    name: kind.name,
    runner: null,
    createdAt: at,
    startedAt: at,
    completedAt: at,
    conclusion:
      fate === "reported" ? "success" : fate === "cancelled in setup" ? "cancelled" : "failure",
    steps: [
      { name: "Run actions/checkout@v5", startedAt: at, completedAt: at, conclusion: "success" },
      {
        name: "Run ./.github/actions/suite-images",
        startedAt: at,
        completedAt: at,
        conclusion: setupFails ? "failure" : "success",
      },
      {
        name: kind.command,
        startedAt: setupFails ? null : at,
        completedAt: setupFails ? null : at,
        conclusion: setupFails
          ? "skipped"
          : fate === "failed in its command"
            ? "failure"
            : "success",
      },
    ],
  };
};

const judgeProductFailure = (cause: "build" | "start", headJourneys: "passed" | "failed") => {
  const commit = "c".repeat(40);
  const runLog =
    "CloudStartFailed: Cloud did not become ready (plan-failed): alchemy dev reported a failure (alchemy dev: run failed; waiting for the next file change to retry.); its whole output, with the error it printed, is in the log. Log: /tmp/x/cloud-template.log\n";
  const startLog =
    "alchemy dev: run failed; waiting for the next file change to retry.\nError: Invalid external emulator configuration\n    at emulators.ts:20:32\n";
  const outcomes = [
    {
      journey: "a.web",
      file: "journeys/test/a.journey.ts",
      status: "not-run" as const,
      durationMs: 0,
      checkpoints: [],
    },
  ];
  const productFailed = productFailureOf({
    buildCode: cause === "build" ? 1 : 0,
    buildLog: "journeys:build: apps:build failed: exit 2\n",
    runCode: cause === "build" ? -1 : 1,
    runLog: cause === "build" ? "" : runLog,
    outcomes,
    run: { tests: [], modulesFailed: [] },
    startLog,
  })!;
  expect(productFailed).toContain(cause === "build" ? "did not build" : "did not start");
  if (cause === "start") expect(productFailed).toContain("Invalid external emulator configuration");
  const machine = (
    shard: number,
    status: "passed" | "failed",
    failed?: string,
  ): JourneySideRun => ({
    side: "after",
    shard,
    commit,
    files: ["journeys/test/a.journey.ts"],
    isolation: "loopback-only namespace",
    buildMs: 1000,
    runMs: 1000,
    replay: `JOURNEY_ONLY=a.web bun run journeys journeys/test/a.journey.ts`,
    network: {
      mode: "isolated",
      how: "this process's namespace has no outside route",
      attempts: [],
    },
    outcomes: failed === undefined ? [{ ...outcomes[0]!, status, durationMs: 1000 }] : outcomes,
    ...(failed === undefined ? {} : { productFailed: failed }),
  });
  const failing = machine(1, "passed", productFailed);
  const other = machine(0, headJourneys);
  const reportOf = (
    group: "checks" | "tests" | "journeys",
    runs: ReadonlyArray<JourneySideRun>,
  ): GateReport => ({
    schema: "executor-gate/v1",
    commits: { head: commit, base: commit, tested: commit },
    tree: commit,
    platform: { os: "linux", arch: "x64", node: "24", bun: "1.4.4", cpus: 16 },
    group,
    startedAt: "2026-11-27T00:00:00.000Z",
    totalMs: 1000,
    steps: runs.map((run) =>
      journeyStepResult({
        run,
        buildCode: run.productFailed !== undefined && cause === "build" ? 1 : 0,
        runCode: 0,
        startedAtMs: 0,
        buildTail: "",
        runTail: "",
        key: "k",
      }),
    ),
    ...(runs.length === 0 ? {} : { journeys: runs }),
    proofCode: { touched: false, paths: [] },
    verdict: "pass",
  });
  const merged = mergeReports(
    [
      reportOf("checks", []),
      reportOf("tests", []),
      reportOf("journeys", [other]),
      reportOf("journeys", [failing]),
    ],
    undefined,
  );
  const step = merged.report.steps.find((candidate) => candidate.id === "journeys-after-1")!;
  expect(step.outcome).toBe("failed");
  expect(step.blocking).toBeUndefined();
  expect(merged.report.verdict).toBe("fail");
  expect(merged.failedElsewhere).toBe(true);
  expect(step.next).toContain("failure of the change");
  expect(step.next).toContain(cause === "build" ? "bun run journeys:build" : failing.replay);
};

const judgeWorkerDeath = (input: {
  readonly ended: "replaced" | "stopped";
  readonly memory: boolean;
  readonly diedAtMs: number;
  readonly journeys: ReadonlyArray<{
    readonly startMs: number;
    readonly durationMs: number;
    readonly status: "passed" | "failed";
  }>;
}) => {
  const commit = "c".repeat(40);
  const origin = Date.parse("2026-11-27T00:00:00.000Z");
  const diedAt = origin + input.diedAtMs;
  const watch = workerDeathWatch();
  const oom = "Fatal process out of memory: Zone";
  const lines: ReadonlyArray<readonly [string, number]> = [
    ["[07:43:30.208] INFO (#34): Plan ready (4.4s)", origin],
    [
      input.ended === "replaced"
        ? '[07:43:31.100] WARN (#140): The Workers runtime for "Api" exited unexpectedly (exit code null, signal SIGABRT); starting a replacement on the same ports.'
        : '[07:43:31.100] ERROR (#140): The Workers runtime for "Api" stopped after 3 restarts within 60 seconds. Fix the crash and restart the dev session.',
      diedAt,
    ],
    ["workerd/server/server.c++:4321: info: inspector listening", diedAt],
    ["[Dashboard] GET /orgs 200", diedAt],
    ...(input.memory ? ([[oom, diedAt]] as const) : []),
    ["[07:43:31.400] INFO (#141): Api ready", diedAt + 300],
    ["  later unrelated line", diedAt + 400],
  ];
  for (const [line, atMs] of lines) watch.observe(line, atMs);
  const deaths = watch.deaths();
  expect(deaths.length).toBe(1);
  expect(deaths[0]!.worker).toBe("Api");
  expect(deaths[0]!.atMs).toBe(diedAt);
  expect(deaths[0]!.tail).not.toContain("[Dashboard] GET /orgs 200");
  expect(deaths[0]!.tail).not.toContain("later unrelated line");
  const ids = input.journeys.map((_, index) => `j${index}.web`);
  const outcomes = input.journeys.map((journey, index) => ({
    journey: ids[index]!,
    file: `journeys/test/j${index}.journey.ts`,
    status: journey.status,
    durationMs: journey.durationMs,
    checkpoints: journey.status === "failed" ? [] : ["cp1"],
    ...(journey.status === "failed" ? { failedAt: "cp1", detail: "the tree differed" } : {}),
  }));
  const times = input.journeys.map((journey, index) => ({
    journey: ids[index]!,
    startedAtMs: origin + journey.startMs,
    durationMs: journey.durationMs,
  }));
  const judged = withWorkerDeaths(outcomes, times, deaths);
  const running = ids.filter((_, index) => {
    const journey = input.journeys[index]!;
    return (
      journey.startMs <= input.diedAtMs && input.diedAtMs <= journey.startMs + journey.durationMs
    );
  });
  expect(judged.died.length).toBe(1);
  const death = judged.died[0]!;
  expect(death.running).toEqual(running);
  expect(death.at).toBe(new Date(diedAt).toISOString());
  if (input.ended === "stopped") expect(deaths[0]!.tail).toEqual([]);
  else if (input.memory) expect(death.reason).toContain(oom);
  expect(death.reason).toContain(input.ended === "replaced" ? "signal SIGABRT" : "not replaced");
  expect(death.cause).toBe(
    `Cloud's Api died during this run (${death.reason}) at ${death.at}; ${running.length === 0 ? "no journey was running" : `these journeys were running: ${running.join(", ")}`}`,
  );
  for (const [index, journey] of input.journeys.entries()) {
    const outcome = judged.outcomes[index]!;
    const inWindow = journey.startMs + journey.durationMs >= input.diedAtMs;
    if (journey.status === "passed") expect(outcome).toEqual(outcomes[index]);
    else if (!inWindow) expect(outcome).toEqual(outcomes[index]);
    else {
      expect(outcome.status).toBe("failed");
      expect(outcome.failedAt).toBeUndefined();
      expect(outcome.detail).toContain("failed while Cloud's Api was being replaced, or after it");
      expect(outcome.detail).toContain("the tree differed");
    }
  }
  const machine: JourneySideRun = {
    side: "after",
    shard: 1,
    commit,
    files: ids.map((_, index) => `journeys/test/j${index}.journey.ts`),
    isolation: "loopback-only namespace",
    buildMs: 1000,
    runMs: 1000,
    replay: `JOURNEY_ONLY=${ids.join(",")} bun run journeys`,
    network: {
      mode: "isolated",
      how: "this process's namespace has no outside route",
      attempts: [],
    },
    outcomes: judged.outcomes,
    productDied: judged.died,
  };
  const { productDied: _, ...withoutDeaths } = machine;
  const headClean: JourneySideRun = {
    ...withoutDeaths,
    shard: 0,
    outcomes: [
      {
        journey: "z.web",
        file: "journeys/test/z.journey.ts",
        status: "passed",
        durationMs: 1,
        checkpoints: [],
      },
    ],
  };
  const step = journeyStepResult({
    run: machine,
    buildCode: 0,
    runCode: input.journeys.some((journey) => journey.status === "failed") ? 1 : 0,
    startedAtMs: 0,
    buildTail: "",
    runTail: "",
    key: "k",
  });
  expect(step.outcome).toBe("failed");
  expect(step.tail!.split("\n")[0]).toBe(death.cause);
  expect(step.next!.startsWith(death.cause)).toBe(true);
  expect(step.tail!.split("bun run journeys --update").length - 1).toBe(
    input.journeys.filter(
      (journey) =>
        journey.status === "failed" && journey.startMs + journey.durationMs < input.diedAtMs,
    ).length,
  );
  const report = (
    runs: ReadonlyArray<JourneySideRun>,
    group: "checks" | "tests" | "journeys",
  ): GateReport => ({
    schema: "executor-gate/v1",
    commits: { head: commit, base: commit, tested: commit },
    tree: commit,
    platform: { os: "linux", arch: "x64", node: "24", bun: "1.4.4", cpus: 16 },
    group,
    startedAt: "2026-11-27T00:00:00.000Z",
    totalMs: 1000,
    steps: runs.map((run) =>
      run === machine
        ? step
        : journeyStepResult({
            run,
            buildCode: 0,
            runCode: 0,
            startedAtMs: 0,
            buildTail: "",
            runTail: "",
            key: "k",
          }),
    ),
    ...(runs.length === 0 ? {} : { journeys: runs }),
    proofCode: { touched: false, paths: [] },
    verdict: "pass",
  });
  const merged = mergeReports(
    [
      report([], "checks"),
      report([], "tests"),
      report([headClean], "journeys"),
      report([machine], "journeys"),
    ],
    undefined,
  );
  expect(step.blocking).toBeUndefined();
  expect(step.next).toContain("failure of the change");
  expect(merged.report.verdict).toBe("fail");
};

tests(declarations, {
  "unprepared-machine-gives-no-verdict": property(
    {
      fates: Schema.Array(Fate).check(Schema.isBetweenLength(1, 5)),
      failedElsewhere: Schema.Boolean,
    },
    ({ fates, failedElsewhere }) =>
      Effect.sync(() => {
        const machines = fates.map((fate, index) => ({
          kind: kinds[index % kinds.length]!,
          fate,
          index,
        }));
        const timeline: Timeline = {
          runCreatedAt: at,
          headCommitAt: null,
          readAt: at,
          jobs: machines
            .filter((machine) => machine.fate !== "no job")
            .map((machine) => jobOf(machine.kind, machine.fate, machine.index)),
        };
        const missing = machines
          .filter((machine) => machine.fate !== "reported")
          .map((machine) => ({
            label: `machine ${machine.index}`,
            jobPrefix: machine.kind.prefix,
          }));
        const result = noVerdictOf({ missing, timeline, failedElsewhere });
        const expected =
          missing.length > 0 &&
          !failedElsewhere &&
          machines.every(
            (machine) => machine.fate === "reported" || machine.fate === "failed in setup",
          );
        expect(result !== undefined).toBe(expected);
        if (result === undefined) return;
        expect(result.map((machine) => machine.job)).toEqual(
          machines
            .filter((machine) => machine.fate !== "reported")
            .map((machine) => machine.kind.name),
        );
        for (const machine of result)
          expect(machine.step).toBe("Run ./.github/actions/suite-images");
        const message = noVerdictMessage({
          commit: "87aa6de024".padEnd(40, "0"),
          unprepared: result,
          errors: new Map([[result[0]!.job, "Error: Unexpected HTTP response: 403"]]),
        });
        expect(message.startsWith("No verdict for 87aa6de024")).toBe(true);
        expect(message).toContain("Error: Unexpected HTTP response: 403");
        for (const machine of result) expect(message).toContain(`"${machine.job}"`);
        expect(message).not.toMatch(/reproduce|fix/u);
      }),
  ),
  "machine-report-carries-the-test-run": property(
    {
      journeys: Schema.Array(
        Schema.Struct({
          own: Schema.Literals(["passed", "failed", "not-run"]),
          test: Schema.Literals(["passed", "failed", "absent"]),
        }),
      ).check(Schema.isBetweenLength(1, 8)),
      buildFails: Schema.Boolean,
      named: Schema.Boolean,
    },
    ({ journeys, buildFails, named }) =>
      Effect.sync(() => {
        const outcomes = journeys.map((journey, index) => ({
          journey: `j${index}.web`,
          file: `journeys/test/j${index}.journey.ts`,
          status: journey.own,
          durationMs: journey.own === "not-run" ? 0 : 1000,
          checkpoints: [],
        }));
        const run = {
          tests: journeys.flatMap((journey, index) =>
            journey.test === "absent"
              ? []
              : [
                  {
                    name: `j${index}.web: a title`,
                    state: journey.test,
                    errors: journey.test === "failed" ? [`Egress denied: socket ${index}`] : [],
                  },
                ],
          ),
          modulesFailed: [{ file: "journeys/test/j0.journey.ts", errors: ["No test suite found"] }],
        };
        const judged = withTestResults(outcomes, run);
        judged.forEach((outcome, index) => {
          const journey = journeys[index]!;
          const failed =
            journey.own === "failed" || (journey.own === "passed" && journey.test === "failed");
          expect(outcome.status).toBe(
            journey.own === "not-run" ? "not-run" : failed ? "failed" : "passed",
          );
          if (journey.own === "passed" && journey.test === "failed")
            expect(outcome.detail).toContain(`Egress denied: socket ${index}`);
        });
        const runLog = named
          ? "\u001b[31mCloudStartFailed\u001b[39m: Cloud did not become ready (prepare): tar could not unpack x.tgz\n"
          : "";
        const failure = productFailureOf({
          buildCode: buildFails ? 1 : 0,
          buildLog: "journeys:build: apps:build failed: exit 2\n",
          runCode: buildFails ? -1 : 1,
          runLog,
          outcomes: buildFails
            ? outcomes.map((outcome) => ({ ...outcome, status: "not-run" as const }))
            : judged,
          run,
        });
        const nothingRan = judged.every((outcome) => outcome.status === "not-run");
        expect(failure !== undefined).toBe(buildFails || nothingRan);
        if (failure === undefined) return;
        expect(failure).toContain("the change's product");
        if (buildFails) expect(failure).toContain("did not build");
        else {
          expect(failure).toContain("did not start");
          expect(failure).toContain(
            named ? "CloudStartFailed: Cloud did not become ready" : "No test suite found",
          );
        }
      }),
  ),
  "a-cloud-worker-death-names-the-cause": property(
    {
      ended: Schema.Literals(["replaced", "stopped"]),
      memory: Schema.Boolean,
      diedAtMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200_000 })),
      journeys: Schema.Array(
        Schema.Struct({
          startMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 150_000 })),
          durationMs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120_000 })),
          status: Schema.Literals(["passed", "failed"]),
        }),
      ).check(Schema.isBetweenLength(1, 4)),
    },
    (input) => Effect.sync(() => judgeWorkerDeath(input)),
  ),
  "hosted-failures-name-the-test": property(
    {
      tests: Schema.Array(
        Schema.Struct({
          file: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
          state: Schema.Literals(["passed", "failed", "skipped"]),
          blankLines: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
          errors: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
        }),
      ).check(Schema.isBetweenLength(0, 26)),
      modules: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
      logged: Schema.Boolean,
    },
    ({ tests: ran, modules, logged }) =>
      Effect.sync(() => {
        const suite = gateSteps.find((step) => step.id === hostedStepId)!.reproduce;
        expect(suite).toBe("bun run test:hosted");
        const fileOf = (index: number) => `apps/hosted/cloud/test/f${index}.hosted.test.ts`;
        const errorsOf = (index: number, blank: number, count: number) =>
          Array.from(
            { length: count },
            (_, at) => `${"\n".repeat(blank)}Error: case ${index} broke ${at}\n    at f.ts:${at}`,
          );
        const run = {
          seed: 42,
          timeZone: "Pacific/Chatham",
          locale: "de_DE.UTF-8",
          breaches: [],
          unhandledErrors: [],
          tests: ran.map((test, index) => ({
            file: fileOf(test.file),
            name: `case ${index}`,
            state: test.state,
            durationMs: 10,
            errors: test.state === "failed" ? errorsOf(index, test.blankLines, test.errors) : [],
          })),
          modulesFailed: Array.from({ length: modules }, (_, index) => ({
            file: fileOf(index),
            errors: [`Error: module ${index} did not load`],
          })),
        };
        const summary = Option.getOrThrow(summarizeTests(JSON.stringify(run), suite));
        const failing = [
          ...run.tests
            .filter((test) => test.state !== "passed")
            .map((test) => ({
              file: test.file,
              name: test.name,
              first:
                test.errors.length === 0
                  ? "it failed with no error"
                  : `Error: ${test.name} broke 0`,
            })),
          ...run.modulesFailed.map((module, index) => ({
            file: module.file,
            name: "(the file failed to load or a hook failed)",
            first: `Error: module ${index} did not load`,
          })),
        ];
        const logTail = logged ? "last line of the hosted log" : undefined;
        const lines = failuresTail(summary, logTail).split("\n");
        const shown = failing.slice(0, 20);
        for (const [index, failure] of shown.entries()) {
          expect(lines[index * 3]).toBe(`✗ ${failure.file} › ${failure.name}`);
          expect(lines[index * 3 + 1]).toBe(`  ${failure.first}`);
          expect(lines[index * 3 + 2]).toBe(
            `  replay: LAB_SEED=42 LAB_TZ=Pacific/Chatham LAB_LANG=de_DE.UTF-8 bun run test:hosted ${failure.file}`,
          );
        }
        const rest = lines.slice(shown.length * 3);
        if (failing.length > 20)
          expect(rest[0]).toBe(
            `and ${failing.length - 20} more failures; replay all: LAB_SEED=42 LAB_TZ=Pacific/Chatham LAB_LANG=de_DE.UTF-8 bun run test:hosted`,
          );
        expect(lines.length).toBe(
          shown.length * 3 + (failing.length > 20 ? 1 : 0) + (logged ? 2 : 0) || 1,
        );
        if (logged) expect(lines.slice(-2)).toEqual(["", "last line of the hosted log"]);
      }),
  ),
  "a-re-run-reads-its-own-reports": property(
    {
      attempts: Schema.Array(
        Schema.Struct({
          number: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
          machines: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
        }),
      ).check(Schema.isBetweenLength(1, 6)),
      ids: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))),
    },
    ({ attempts: drawn, ids }) =>
      Effect.sync(() => {
        const numbers = new Set<number>();
        const attempts = [...drawn, { number: 1, machines: 3 }, { number: 11, machines: 1 }].filter(
          (entry) => {
            if (numbers.has(entry.number)) return false;
            numbers.add(entry.number);
            return true;
          },
        );
        const uploads = attempts.flatMap((written, index) => {
          const attempt = written.number;
          const names = [
            "gate-plan",
            "gate-checks",
            "gate-tests",
            ...Array.from(
              { length: written.machines },
              (_, shard) => `gate-journeys-after-${shard}`,
            ),
            ...Array.from(
              { length: written.machines },
              (_, shard) => `evidence-journeys-after-${shard}`,
            ),
          ].map((name) => `${name}-attempt-${attempt}`);
          return [...names, "gate-report"].map((name, at) => ({
            id: ids[(index * 97 + at) % Math.max(1, ids.length)] ?? 5_000 - index * 97 - at,
            name,
            created_at: new Date(
              Date.parse("2026-11-27T07:25:00.000Z") + attempt * 400_000 + at * 10,
            ).toISOString(),
            expired: false,
            attempt,
          }));
        });
        for (const { number: attempt } of attempts) {
          const own = (prefix: string) =>
            uploads
              .filter((upload) => upload.attempt === attempt && upload.name.startsWith(prefix))
              .filter((upload) => upload.name !== "gate-report")
              .map((upload) => upload.name)
              .toSorted();
          const read = (pattern: string) =>
            artifactsToDownload(uploads, { patterns: [pattern], excluded: [] })
              .map((artifact) => artifact.name)
              .toSorted();
          expect(read(`gate-*-attempt-${attempt}`)).toEqual(own("gate-"));
          expect(read(`evidence-journeys-*-attempt-${attempt}`)).toEqual(own("evidence-journeys-"));
          for (const name of read(`gate-*-attempt-${attempt}`))
            expect(name.endsWith(`-attempt-${attempt}`)).toBe(true);
          expect(read(`gate-*-attempt-${attempt}`)).not.toContain("gate-report");
        }
      }),
  ),
  "head-product-failure-fails-the-change": property(
    {
      cause: Schema.Literals(["build", "start"]),
      headJourneys: Schema.Literals(["passed", "failed"]),
    },
    ({ cause, headJourneys }) => Effect.sync(() => judgeProductFailure(cause, headJourneys)),
  ),
});

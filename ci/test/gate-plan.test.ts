import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  attemptClock,
  attemptClockVariable,
  clockEndsAtMs,
  handedClockOf,
} from "../src/implementation/gate/attempt-clock.ts";
import type { Journey } from "../../journeys/src/contracts/journey.ts";
import {
  AdmissionUnitResultJson,
  StepId,
  type AdmissionUnit,
  type GatePlan,
  type JourneySideRun,
  type KnownResult,
  type StepResult,
  type Timeline,
  type TestSummary,
} from "../src/contracts/gate.ts";
import {
  journeyHarnessPaths,
  hostedHarnessPaths,
  admissionMachineMemoryMb,
  admissionMemoryReserveMb,
  admissionRunsPerFile,
  unmeasuredStartMs,
  admissionTestFileSetupMs,
  backlogUnitBudgetMs,
  workEndsByMs,
  awaitedUnitsEndByMs,
  admissionFileSeparator,
  admissionMachineCpus,
  admissionUnitBudgetMs,
  admissionUnitsLater,
  admissionUnitsNow,
  harnessCheckRuns,
  hostedJourneyPrepareMs,
  journeyFileOf,
  journeyPoolOf,
} from "../src/contracts/gate-paths.ts";
import {
  CommitSha,
  contractDiffTruncated,
  evidenceProblems,
  summarizeContractDiff,
  unexpectedChange,
  verdictOf,
  type Check,
  type ManifestPlan,
} from "../src/contracts/proof-manifest.ts";
import {
  finishedUnitKey,
  finishedUnitsFile,
  finishedUnitsOf,
  harnessAssignment,
  harnessCheckUnits,
  harnessLockfileDigest,
  journeyFiles,
  journeyAdmission,
  journeyRunsPerCell,
  journeyRecordKey,
  journeySliceKeys,
  admissionInputs,
  planHosted,
  planJourneys,
  readFinishedUnits,
  rootManifestDigest,
  journeyStepsOf,
  shardJourneys,
  journeyBatchUnits,
  journeyBudgetOf,
  productStartKey,
  recordProductStarts,
  runsThatFit,
  startMsOf,
  unitWallMs,
  shardLimits,
  plannedMachineMs,
  resolveCommitsIn,
  runScopeOf,
  scheduleAdmission,
  journeyCostKey,
  unitMemoryOf,
  unitParallelism,
  sampleClassOf,
  sampleLoadOf,
  tooBigCosts,
  runCostMs,
  runCostKey,
  type History,
  unitBudgetOf,
  unitsOfFile,
} from "../src/implementation/gate/plan.ts";
import { journeyHarnessCheck as listedJourneys } from "../src/implementation/gate/plan.ts";
import { handRunOf } from "../src/implementation/gate/hand-run.ts";
import { admissionResults, recordBacklogUnits } from "../src/implementation/gate/commands.ts";
import { journeySlices } from "../src/implementation/gate/journey-slices.ts";
import {
  imageWaitOf,
  machineCostsOf,
  machineHistoryRuns,
  machineTimesOf,
  measuredMachineCosts,
  journeyWallBudgetMs,
  recordMachineRun,
  staleCostMargin,
  type MachineHistory,
} from "../src/implementation/gate/machine-costs.ts";
import { journeys as declaredJourneys } from "../../journeys/src/journeys/index.ts";
import { pairExpectationOf } from "../src/implementation/gate/journey-evidence.ts";
import { flakeEventOf } from "../src/implementation/gate/watch.ts";
import {
  admissionMatrix,
  admissionRunSeed,
  journeyAdmissionMatrix,
  journeyRunEndOf,
  memoryRefusalExitCode,
  admissionSeedNote,
  cellParallelism,
  unitDeadlineMs,
} from "../src/contracts/admission.ts";
import { inputsNoteOf, lateCause } from "../src/implementation/gate/report.ts";
import declarations from "./gate-plan.verifies.ts";

const web = {
  id: "browse-apps.web",
  feature: "apps.browse-apps",
  surface: "local-web",
  title: "Apps page",
  instance: "local",
  proves: ["apps.browse-apps/list"],
  checkpoints: [
    { id: "listed", behavior: "apps.browse-apps/list", caption: "Listed" },
    { id: "narrowed", behavior: "apps.browse-apps/list", caption: "Narrowed" },
  ],
} as const satisfies Journey;

const skills = {
  id: "read-skills.mcp",
  feature: "skills.read-skills",
  surface: "mcp",
  title: "Skills over MCP",
  instance: "local",
  proves: ["skills.read-skills/list-skills"],
  checkpoints: [],
} as const satisfies Journey;

const paths = {
  docs: "apps/docs/content/intro.mdx",
  hosted: "apps/hosted/cloud/src/main.ts",
  product: "packages/ui/src/button.tsx",
  listed: "journeys/test/__journeys__/browse-apps.web/listed.aria.yml",
  narrowed: "journeys/test/__journeys__/browse-apps.web/narrowed.aria.yml",
  skillsBody: "journeys/test/read-skills.journey.ts",
} as const;
type PathName = keyof typeof paths;
const pathNames = Object.keys(paths) as ReadonlyArray<PathName>;

const commit = Schema.decodeSync(CommitSha);

const summary = (failed: ReadonlyArray<string>): TestSummary => ({
  seed: 7,
  timeZone: "UTC",
  locale: "C.UTF-8",
  passed: 3 - failed.length,
  failed: failed.length,
  breaches: [],
  unhandledErrors: [],
  files: [],
  failures: failed.map((name) => ({ file: "a.test.ts", name, errors: [], replay: "" })),
  replay: "LAB_SEED=7 bun run test",
});

tests(declarations, {
  "a-hand-run-fits-its-machine": property(
    {
      machineGb: Schema.Int.check(Schema.isBetween({ minimum: 8, maximum: 64 })),
      cpus: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 32 })),
      cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
      pool: Schema.Literals(["cloud", "self-host", "local"]),
      members: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 })),
      inGithubActions: Schema.Boolean,
      sized: Schema.Boolean,
      evidenceInsideCheckout: Schema.Boolean,
    },
    ({ machineGb, cpus, cell, pool, members, inGithubActions, sized, evidenceInsideCheckout }) =>
      Effect.sync(() => {
        const ids = [
          ...new Set(
            listedJourneys({
              key: "h",
              finished: new Map(),
              costs: new Map(),
              timings: new Map(),
            }).units.flatMap((unit) => (unit.journeys ?? []).map((member) => member.journey)),
          ),
        ].filter((id) =>
          pool === "local" ? !/-(cloud|self-host)$/u.test(id) : id.endsWith(`-${pool}`),
        );
        const unit = {
          kind: "journeys" as const,
          file: "journeys/test/x.journey.ts",
          journeys: ids.slice(0, members).map((journey) => ({ journey, key: "" })),
        };
        const machineMb = machineGb * 1024;
        const hand = handRunOf({
          sizedToThisMachine: sized,
          inGithubActions,
          machineMb,
          cpus,
          unit,
          cell: journeyAdmissionMatrix[cell]!,
          cellIndex: cell,
          evidence: {
            out: "/work/checkout/.gate/admission",
            insideCheckout: evidenceInsideCheckout,
          },
        });
        if (evidenceInsideCheckout) {
          expect(hand.refused).toContain(
            "--out /work/checkout/.gate/admission is inside a git checkout",
          );
          expect(hand.refused).toContain("Nothing ran");
          return;
        }
        if (sized && inGithubActions) {
          expect(hand.refused).toContain(
            "the gate's own jobs always run units as they were planned",
          );
          return;
        }
        const planned = unitMemoryOf(unit, journeyAdmissionMatrix[cell]!, cpus);
        if (!sized) {
          expect(hand.refused).toBeUndefined();
          if (hand.refused === undefined) {
            expect(hand.memory).toEqual(planned);
            expect(hand.line).toBeUndefined();
          }
          return;
        }
        const room = machineMb - admissionMemoryReserveMb;
        if (planned!.shareMb > room) {
          expect(hand.refused).toContain("Nothing ran");
          return;
        }
        expect(hand.refused).toBeUndefined();
        if (hand.refused !== undefined) return;
        expect(hand.memory!.machineMb).toBe(machineMb);
        expect(hand.memory!.shareMb * hand.memory!.runsAtOnce).toBeLessThanOrEqual(room);
        expect(hand.parallel).toBeGreaterThanOrEqual(1);
        expect(hand.parallel * hand.memory!.shareMb).toBeLessThanOrEqual(room);
        expect(hand.line).toContain(
          `a hand-run sized to this machine, ${machineGb} GB and ${cpus} CPUs`,
        );
      }),
  ),
  "a-re-run-keeps-its-clock": property(
    {
      attempt: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      delaySeconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 * 3600 })),
      planSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 40 })),
      unitStartSeconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 })),
      journeySeconds: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 40 })),
      ).check(Schema.isBetweenLength(1, 40)),
    },
    ({ attempt, delaySeconds, planSeconds, unitStartSeconds, journeySeconds }) =>
      Effect.promise(async () => {
        const pushedAt = Date.parse("2026-11-27T05:28:44.000Z");
        const attemptStartedAt = attempt === 1 ? pushedAt : pushedAt + delaySeconds * 1000;
        const env = {
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_RUN_ATTEMPT: String(attempt),
          GITHUB_RUN_ID: "45946043698",
        };
        let asked = 0;
        const eventPushedAt = () => new Date(pushedAt).toISOString();
        const clock = (await attemptClock(
          env,
          async () => {
            asked += 1;
            return new Date(attemptStartedAt).toISOString();
          },
          eventPushedAt,
        ))!;
        expect(Date.parse(clock.startedAt)).toBe(attemptStartedAt);
        expect(clock.from).toBe(attempt === 1 ? "push" : "re-run");
        expect(asked).toBe(attempt === 1 ? 0 : 1);
        const handed = { ...env, [attemptClockVariable]: JSON.stringify(clock) };
        expect(handedClockOf(handed)).toEqual(clock);
        expect(
          await attemptClock(handed, () => Promise.reject(new Error("asked again")), eventPushedAt),
        ).toEqual(clock);
        expect(handedClockOf({ ...handed, GITHUB_RUN_ATTEMPT: String(attempt + 1) })).toBe(
          undefined,
        );
        const plannedAtMs = Date.parse("2026-11-27T05:00:00.000Z") + planSeconds * 1000;
        const sincePlan = plannedAtMs - Date.parse("2026-11-27T05:00:00.000Z");
        const items = journeySeconds.map((seconds, index) => ({
          journey: `j${index}`,
          file: `journeys/test/f${index % 9}.journey.ts`,
          pool: "local" as const,
          estimatedMs: seconds * 1000,
        }));
        const firstRun = shardJourneys(items, {}, ["after"], shardLimits, sincePlan);
        const thisRun = shardJourneys(
          items,
          {},
          ["after"],
          shardLimits,
          attemptStartedAt + planSeconds * 1000 - Date.parse(clock.startedAt),
        );
        expect(thisRun).toEqual(firstRun);
        const startsAt = attemptStartedAt + (planSeconds + unitStartSeconds) * 1000;
        const plannedUnitMs = awaitedUnitsEndByMs - (planSeconds + unitStartSeconds) * 1000;
        const { deadlineMs } = unitDeadlineMs({
          budgetMs: undefined,
          endsAtMs: clockEndsAtMs(clock, awaitedUnitsEndByMs),
          nowMs: startsAt,
        });
        expect(deadlineMs).toBe(plannedUnitMs);
      }),
  ),
  "plans-what-a-change-reaches": property(
    {
      changed: Schema.Array(
        Schema.Struct({
          path: Schema.Literals(pathNames),
          status: Schema.Literals(["A", "M"]),
        }),
      ).check(Schema.isBetweenLength(0, 4)),
    },
    ({ changed: generated }) =>
      Effect.sync(() => {
        const changed = generated.filter(
          (change, index) => generated.findIndex((other) => other.path === change.path) === index,
        );
        const changes = changed.map((change) => ({
          status: change.status,
          path: paths[change.path],
        }));
        const plan = planJourneys({
          kind: "pull-request",
          changes,
          productDirectories: ["packages/ui"],
          contract: { features: new Map(), unattributed: [] },
          journeys: [web, skills],
        });
        const has = (name: PathName, status?: string) =>
          changed.some(
            (change) => change.path === name && (status === undefined || change.status === status),
          );
        const all = has("product");
        const webPlanned = all || has("listed") || has("narrowed");
        const skillsPlanned = all || has("skillsBody");
        expect(plan.planned.map((journey) => journey.id).toSorted()).toEqual([
          ...(webPlanned ? ["browse-apps.web"] : []),
          ...(skillsPlanned ? ["read-skills.mcp"] : []),
        ]);
        const planned = plan.planned.find((journey) => journey.id === "browse-apps.web");
        if (planned !== undefined)
          expect(planned.expectedChanged).toEqual(
            (["listed", "narrowed"] as const).filter((name) => has(name, "M")),
          );
      }),
  ),
  "harness-check-covers-every-file": property(
    {
      kind: Schema.Literals(["tests", "hosted", "journeys"]),
      count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 420 })),
      files: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 120_000 })),
      ).check(Schema.isBetweenLength(1, 40)),
      rotate: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 419 })),
    },
    ({ kind, count, files, rotate }) =>
      Effect.sync(() => {
        const entries = Array.from({ length: count }, (_, index) => ({
          file: `f${String(index).padStart(3, "0")}.test.ts`,
          shape: { totalMs: files[index % files.length]!, longestMs: files[index % files.length]! },
        }));
        const cells = (
          kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus)
        ).length;
        const units = harnessCheckUnits({ kind, key: "k", files: entries });
        const runsOf = new Map<string, number>();
        for (const unit of units)
          for (const file of unit.file.split(admissionFileSeparator))
            runsOf.set(
              `${file} ${unit.cell}`,
              (runsOf.get(`${file} ${unit.cell}`) ?? 0) + unit.runs,
            );
        const total = Math.max(harnessCheckRuns[kind], count);
        expect([...runsOf.values()].reduce((sum, runs) => sum + runs, 0)).toBe(total);
        const evenly = (runs: ReadonlyArray<number>) =>
          expect(Math.max(...runs) - Math.min(...runs)).toBeLessThanOrEqual(1);
        const totalOf = (file: string) =>
          Array.from({ length: cells }, (_, cell) => runsOf.get(`${file} ${cell}`) ?? 0).reduce(
            (sum, runs) => sum + runs,
            0,
          );
        evenly(entries.map((entry) => totalOf(entry.file)));
        for (let cell = 0; cell < cells; cell += 1) {
          const here = entries.reduce(
            (sum, entry) => sum + (runsOf.get(`${entry.file} ${cell}`) ?? 0),
            0,
          );
          expect(here).toBeGreaterThanOrEqual(
            entries.reduce((sum, entry) => sum + Math.floor(totalOf(entry.file) / cells), 0),
          );
          expect(here).toBeLessThanOrEqual(
            entries.reduce((sum, entry) => sum + Math.ceil(totalOf(entry.file) / cells), 0),
          );
        }
        for (const entry of entries) {
          const mine = Array.from(
            { length: cells },
            (_, cell) => runsOf.get(`${entry.file} ${cell}`) ?? 0,
          );
          expect(mine.reduce((sum, runs) => sum + runs, 0)).toBeGreaterThanOrEqual(1);
          evenly(mine);
        }
        const reordered = [
          ...entries.slice(rotate % count),
          ...entries.slice(0, rotate % count),
        ].toReversed();
        expect(harnessCheckUnits({ kind, key: "k", files: reordered })).toEqual(units);
        expect(new Set(units.map((unit) => unit.cacheKey)).size).toBe(units.length);
        for (const unit of units)
          if (unit.file.includes(admissionFileSeparator))
            expect(unit.estimatedMs).toBeLessThanOrEqual(
              admissionUnitBudgetMs[kind] + (kind === "hosted" ? 70_000 : 0),
            );
      }),
  ),
  "a-slice-key-names-its-slice": property(
    {
      kind: Schema.Literals(["tests", "hosted", "journeys"]),
      count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
      firstMs: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 300_000 })),
      secondMs: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 300_000 })),
    },
    ({ kind, count, firstMs, secondMs }) =>
      Effect.sync(() => {
        const key = "a".repeat(64);
        const unitsAt = (ms: number): ReadonlyArray<AdmissionUnit> => {
          if (kind === "journeys") {
            const priced = declaredJourneys.slice(0, count).map((journey) => journey.id);
            return listedJourneys({
              key,
              finished: new Map(),
              costs: new Map(
                priced.flatMap((journey) =>
                  Array.from(
                    { length: 12 },
                    (_, cell) => [journeyCostKey(journey, cell), ms] as const,
                  ),
                ),
              ),
              timings: new Map(),
            }).units;
          }
          const files = Array.from(
            { length: count },
            (_, index) =>
              `${kind === "hosted" ? "apps/hosted/x" : "packages/x"}/test/k${index}.test.ts`,
          );
          return harnessCheckUnits({
            kind,
            key,
            files: files.map((file) => ({ file, shape: { totalMs: 3_000, longestMs: 1_000 } })),
            measured: new Map(
              files.flatMap((file) =>
                Array.from(
                  { length: 12 },
                  (_, cell) => [runCostKey(kind, file, cell), ms] as const,
                ),
              ),
            ),
          });
        };
        const sliceOf = (unit: AdmissionUnit) => ({
          file: unit.file,
          members: unit.journeys?.map((member) => member.key) ?? [],
          cell: unit.cell,
          runs: unit.runs,
        });
        const first = unitsAt(firstMs);
        const second = unitsAt(secondMs);
        for (const units of [first, second])
          expect(new Set(units.map((unit) => unit.cacheKey)).size).toBe(units.length);
        const byKey = new Map(first.map((unit) => [unit.cacheKey, unit]));
        for (const unit of second) {
          const earlier = byKey.get(unit.cacheKey);
          if (earlier !== undefined) expect(sliceOf(unit)).toEqual(sliceOf(earlier));
        }
      }),
  ),
  "harness-check-fills-the-backlog": property(
    {
      budget: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 })),
      harnessUnits: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600 })),
      ownFiles: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
      finishedEvery: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 })),
    },
    ({ budget, harnessUnits, ownFiles, finishedEvery }) =>
      Effect.sync(() => {
        const unitOf = (file: string, key: string, index: number): AdmissionUnit => ({
          kind: "tests",
          file,
          key,
          cell: index % 12,
          part: Math.floor(index / 12),
          runs: 1,
          estimatedMs: 60_000,
          cacheKey: `gate-adm-v2-testsh-${key}-${index}`,
        });
        const harness = {
          kind: "tests" as const,
          file: "harness:tests",
          key: "harness",
          units: Array.from({ length: harnessUnits }, (_, index) =>
            unitOf("f.test.ts", "harness", index),
          ),
        };
        const own = Array.from({ length: ownFiles }, (_, file) => ({
          kind: "tests" as const,
          file: `own${file}.test.ts`,
          key: `own${file}`,
          units: Array.from({ length: 12 }, (_, index) =>
            unitOf(`own${file}.test.ts`, `own${file}`, index),
          ),
        }));
        const groups = [harness, ...own];
        const finished = finishedUnitsOf(
          finishedEvery === 0
            ? []
            : groups.flatMap((group) =>
                group.units
                  .filter((_, index) => index % finishedEvery === 0)
                  .map((unit) => `${unit.cacheKey}--passed--r1`),
              ),
        );
        const scheduled = scheduleAdmission(groups, finished, budget);
        const { now, later, deferred } = scheduled.units;
        const isHarness = (unit: AdmissionUnit) => unit.key === "harness";
        const pending = (units: ReadonlyArray<AdmissionUnit>) =>
          units.filter((unit) => !finished.has(unit.cacheKey));
        const all = [...now, ...later];
        for (const unit of all) expect(finished.has(unit.cacheKey)).toBe(false);
        expect(new Set(all.map((unit) => unit.cacheKey)).size).toBe(all.length);
        expect(now.length).toBeLessThanOrEqual(admissionUnitsNow);
        expect(later.length).toBeLessThanOrEqual(admissionUnitsLater);
        expect(all.filter((unit) => !isHarness(unit)).length).toBeLessThanOrEqual(budget);
        const waiting = groups.flatMap((group) => pending(group.units)).length;
        expect(all.length + deferred).toBe(waiting);
        const harnessWaiting = pending(harness.units).length;
        const harnessScheduled = all.filter(isHarness).length;
        if (harnessScheduled < harnessWaiting) expect(later.length).toBe(admissionUnitsLater);
        if (budget === 0) {
          expect(now).toEqual([]);
          expect(later.length).toBe(Math.min(admissionUnitsLater, harnessWaiting));
        }
      }),
  ),
  "a-roster-change-moves-only-its-member": property(
    {
      kind: Schema.Literals(["tests", "hosted", "journeys"]),
      count: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 420 })),
      at: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 419 })),
      insert: Schema.Boolean,
    },
    ({ kind, count, at, insert }) =>
      Effect.sync(() => {
        const members = Array.from({ length: count }, (_, index) => `m${index}.test.ts`);
        const changed = insert
          ? [...members.slice(0, at % count), `added${at}.test.ts`, ...members.slice(at % count)]
          : members.filter((_, index) => index !== at % count);
        const before = harnessAssignment(kind, members);
        const after = harnessAssignment(kind, changed);
        expect(after.total).toBe(Math.max(harnessCheckRuns[kind], changed.length));
        const cellsOf = (assigned: typeof before, member: string) =>
          Array.from({ length: assigned.cells }, (_, cell) => assigned.runsIn(member, cell));
        for (const member of members.filter((candidate) => changed.includes(candidate))) {
          const was = cellsOf(before, member);
          const now = cellsOf(after, member);
          const sum = (runs: ReadonlyArray<number>) => runs.reduce((total, run) => total + run, 0);
          expect(sum(was.map((runs, cell) => Math.min(runs, now[cell]!)))).toBe(
            Math.min(sum(was), sum(now)),
          );
          if (sum(was) === sum(now)) expect(now).toEqual(was);
        }
      }),
  ),
  "the-backlog-fits-one-matrix": property(
    {
      budget: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 })),
      units: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 900 })),
      harnessShare: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
      awaited: Schema.Boolean,
      sample: Schema.Boolean,
    },
    ({ budget, units, harnessShare, awaited, sample }) =>
      Effect.sync(() => {
        const harnessCount = Math.floor((units * harnessShare) / 4);
        const unitOf = (key: string, index: number, minutes: number): AdmissionUnit => ({
          kind: "tests",
          file: `${key}.test.ts`,
          key,
          cell: index % 12,
          part: Math.floor(index / 12),
          runs: 1,
          estimatedMs: minutes * 60_000,
          cacheKey: `gate-adm-v2-tests-${key}-${index}`,
        });
        const groups = [
          {
            kind: "tests" as const,
            file: "harness:tests",
            key: "harness",
            units: Array.from({ length: harnessCount }, (_, index) =>
              unitOf("harness", index, 1 + (index % 30)),
            ),
          },
          {
            kind: "tests" as const,
            file: "own.test.ts",
            key: "own",
            units: Array.from({ length: units - harnessCount }, (_, index) =>
              unitOf("own", index, 1 + (index % 30)),
            ),
          },
        ];
        const scheduled = scheduleAdmission(groups, new Map(), budget, awaited, sample);
        const { now, later, deferred } = scheduled.units;
        expect(later.length).toBeLessThanOrEqual(admissionUnitsLater);
        expect(now.length).toBeLessThanOrEqual(admissionUnitsNow);
        if (!awaited) expect(now).toEqual([]);
        expect(now.length + later.length + deferred).toBe(units);
      }),
  ),
  "journey-batches-ask-what-they-owe": property(
    {
      count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 })),
      offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 })),
      required: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
      passed: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 }))).check(
        Schema.isBetweenLength(1, 40),
      ),
    },
    ({ count, offset, required, passed }) =>
      Effect.sync(() => {
        const subjects = Array.from(
          { length: Math.min(count, declaredJourneys.length) },
          (_, index) => {
            const journey = declaredJourneys[(offset + index) % declaredJourneys.length]!;
            return {
              journey: journey.id,
              file: journeyFileOf(journey.id),
              key: `${index.toString(16).padStart(40, "0")}${"cd".repeat(12)}`,
            };
          },
        );
        const passedIn = (subject: number, cell: number) =>
          passed[(subject * 6 + cell) % passed.length]!;
        const finished = finishedUnitsOf(
          subjects.flatMap((subject, index) =>
            [0, 1, 2, 3, 4, 5].flatMap((cell) =>
              passedIn(index, cell) === 0
                ? []
                : [
                    finishedUnitKey(
                      journeyRecordKey({
                        journeyKey: subject.key,
                        cell,
                        unitKey: "e".repeat(12),
                        part: 0,
                        members: 1,
                      }),
                      { outcome: "passed", runs: passedIn(index, cell) },
                    ),
                  ],
            ),
          ),
        );
        const planned = journeyAdmission({
          subjects,
          finished,
          costs: new Map(),
          timings: new Map(),
          runsPerCell: required,
        });
        const units = planned.groups.flatMap((group) => group.units);
        for (const [index, subject] of subjects.entries())
          for (let cell = 0; cell < 6; cell += 1)
            expect(
              units
                .filter(
                  (unit) =>
                    unit.cell === cell &&
                    unit.journeys!.some((member) => member.key === subject.key),
                )
                .reduce((sum, unit) => sum + unit.runs, 0),
            ).toBe(Math.max(0, required - passedIn(index, cell)));
      }),
  ),
  "admission-units-cover-every-run": property(
    {
      kind: Schema.Literals(["tests", "journeys"]),
      fileMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60_000 })),
      measuredMs: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 300_000 })),
      measured: Schema.Boolean,
    },
    ({ kind, fileMs, measuredMs, measured }) =>
      Effect.sync(() => {
        const costs = new Map(measured ? [[`${kind} a.test.ts 1`, measuredMs] as const] : []);
        const units = unitsOfFile(
          kind,
          "a.test.ts",
          "k",
          { totalMs: fileMs, longestMs: fileMs },
          costs,
        );
        expect(units.reduce((sum, unit) => sum + unit.runs, 0)).toBeGreaterThanOrEqual(
          admissionRunsPerFile[kind],
        );
        for (const cell of new Set(units.map((unit) => unit.cell))) {
          const mine = units.filter((unit) => unit.cell === cell);
          expect(mine.map((unit) => unit.part)).toEqual(mine.map((_, index) => index));
          const waveMs = Math.min(...mine.map((unit) => unit.estimatedMs));
          for (const unit of mine) {
            expect(unit.estimatedMs <= Math.max(unitBudgetOf(unit), waveMs)).toBe(true);
            if (unit.budgetMs !== undefined) {
              expect(unit.budgetMs).toBe(backlogUnitBudgetMs);
              expect(
                waveMs > admissionUnitBudgetMs[kind] ||
                  unit.estimatedMs > admissionUnitBudgetMs[kind],
              ).toBe(true);
            }
          }
        }
        expect(new Set(units.map((unit) => unit.cacheKey)).size).toBe(units.length);
      }),
  ),
  "admission-runs-only-unfinished-units": property(
    {
      finished: Schema.Array(
        Schema.Struct({
          file: Schema.Literals(["a", "b"]),
          index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 40 })),
          outcome: Schema.Literals(["passed", "failed", "unfinishable"]),
          partial: Schema.Boolean,
        }),
      ).check(Schema.isBetweenLength(0, 30)),
      budget: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 300 })),
    },
    ({ finished, budget }) =>
      Effect.sync(() => {
        const files = (["a", "b"] as const).map((file) => ({
          kind: "tests" as const,
          file,
          key: `key-${file}`,
          units: unitsOfFile("tests", file, `key-${file}`, { totalMs: 2_000, longestMs: 2_000 }),
        }));
        const unitsFor = (file: string) => files.find((entry) => entry.file === file)!.units;
        const recorded = new Map<
          string,
          { outcome: "passed" | "failed" | "unfinishable"; runs: number }
        >();
        for (const entry of finished) {
          const units = unitsFor(entry.file);
          const unit = units[entry.index % units.length]!;
          if (recorded.has(unit.cacheKey)) continue;
          const runs =
            entry.outcome === "unfinishable"
              ? 0
              : entry.partial && unit.runs > 1
                ? Math.floor(unit.runs / 2)
                : unit.runs;
          recorded.set(unit.cacheKey, { outcome: entry.outcome, runs });
        }
        const done = finishedUnitsOf(
          [...recorded].map(([cacheKey, record]) =>
            finishedUnitKey(cacheKey, {
              outcome: record.outcome,
              runs: record.runs,
              runningMs: admissionUnitBudgetMs.tests,
            }),
          ),
        );
        const scheduled = scheduleAdmission(files, done, budget);
        const all = [...scheduled.units.now, ...scheduled.units.later];
        for (const unit of all) expect(done.has(unit.cacheKey)).toBe(false);
        expect(all.length).toBeLessThanOrEqual(budget);
        let waiting = 0;
        for (const plan of scheduled.plans) {
          const units = unitsFor(plan.file);
          const has = (outcome: string) =>
            units.some((unit) => recorded.get(unit.cacheKey)?.outcome === outcome);
          const failed = has("failed");
          const unfinishable = !failed && has("unfinishable");
          const left = units.flatMap((unit) => {
            const record = recorded.get(unit.cacheKey);
            if (record === undefined) return [{ cacheKey: unit.cacheKey, runs: unit.runs }];
            if (record.outcome === "unfinishable") return [];
            return record.runs < unit.runs
              ? [{ cacheKey: `${unit.cacheKey}-k1`, runs: unit.runs - record.runs }]
              : [];
          });
          expect(plan.state).toBe(
            failed
              ? "failed"
              : unfinishable
                ? "unfinishable"
                : left.length === 0
                  ? "reused"
                  : "pending",
          );
          const here = all
            .filter((unit) => unit.file === plan.file)
            .map((unit) => ({ cacheKey: unit.cacheKey, runs: unit.runs }));
          const open = failed || unfinishable ? [] : left;
          waiting += open.length;
          for (const unit of here) expect(open).toContainEqual(unit);
        }
        expect(all.length + scheduled.units.deferred).toBe(waiting);
        if (budget >= waiting) expect(all.length).toBe(waiting);
      }),
  ),
  "journey-key-follows-what-it-reaches": property(
    {
      journeys: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 5 })),
      shared: Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(5, 5)),
      support: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: -1, maximum: 2 }))).check(
        Schema.isBetweenLength(5, 5),
      ),
      edit: Schema.Literals(["body", "helper", "shared", "support", "declaration"]),
      target: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
    },
    ({ journeys, shared, support, edit, target }) =>
      Effect.sync(() => {
        const ids = Array.from({ length: journeys }, (_, index) => index);
        const editedSupport = support[target % journeys]! < 0 ? 0 : support[target % journeys]!;
        const sources = (mark: string) => {
          const at = (what: string, index: number) =>
            edit === what && (what === "shared" ? true : index === target % journeys) ? mark : "";
          return new Map([
            [
              "journeys/src/journeys/demo.ts",
              ids
                .map(
                  (index) =>
                    `export const j${index} = {\n  id: "demo.j${index}",\n  title: \`journey ${index}${at("declaration", index)}\`,\n};\n`,
                )
                .join("\n"),
            ],
            [
              "journeys/test/support/demo.ts",
              [0, 1, 2]
                .map(
                  (index) =>
                    `export const s${index} = (value: string) =>\n  value.replace(/[/]+/gu, "${index}${edit === "support" && index === editedSupport ? mark : ""}");\n`,
                )
                .join("\n"),
            ],
            [
              "journeys/test/demo.journey.ts",
              [
                `import { journey } from "../src/implementation/harness.ts";`,
                `import { ${ids.map((index) => `j${index}`).join(", ")} } from "../src/journeys/demo.ts";`,
                `import { s0, s1, s2 } from "./support/demo.ts";`,
                "",
                `const shared = (value: number) => \`shared \${value}${at("shared", 0)}\`;`,
                "",
                ...ids.map((index) => {
                  const uses = [
                    ...(shared[index]! ? ["shared(1)"] : []),
                    ...(support[index]! >= 0
                      ? [`s${support[index]!}(\`\${"a"}/b${at("helper", index)}\`)`]
                      : [`"${at("helper", index)}"`]),
                  ];
                  return `const h${index} = () =>\n  [\n    ${uses.join(",\n    ")},\n  ].join("");\n`;
                }),
                ...ids.map(
                  (index) =>
                    `journey(j${index}, () => {\n  const value = h${index}();\n  return value.length > ${index}${at("body", index) === "" ? "" : " + 1"};\n});\n`,
                ),
              ].join("\n"),
            ],
          ]);
        };
        const slicesOf = (files: ReadonlyMap<string, string>) =>
          journeySlices({
            file: "journeys/test/demo.journey.ts",
            read: (path) => files.get(path),
            covered: (path) => path.startsWith("journeys/src/implementation/"),
            journeysNamed: (module, exported) =>
              module === "journeys/src/journeys/demo.ts" && /^j\d+$/u.test(exported)
                ? [`demo.${exported}`]
                : undefined,
          });
        const before = slicesOf(sources(""));
        const after = slicesOf(sources("edited"));
        expect([...before.keys()].toSorted()).toEqual(ids.map((index) => `demo.j${index}`));
        const changed = ids.filter(
          (index) =>
            JSON.stringify(before.get(`demo.j${index}`)) !==
            JSON.stringify(after.get(`demo.j${index}`)),
        );
        const reaches = ids.filter((index) =>
          edit === "shared"
            ? shared[index]!
            : edit === "support"
              ? support[index]! === editedSupport
              : index === target % journeys,
        );
        expect(changed).toEqual(reaches);
      }),
  ),
  "journey-admission-covers-every-run": property(
    {
      count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 })),
      offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 })),
      records: Schema.Array(
        Schema.Struct({
          subject: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
          cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
          outcome: Schema.Literals(["passed", "failed", "unfinishable"]),
          runs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
          batch: Schema.Boolean,
          short: Schema.Boolean,
        }),
      ).check(Schema.isBetweenLength(0, 40)),
    },
    ({ count, offset, records }) =>
      Effect.sync(() => {
        const hosted = declaredJourneys.filter((journey) =>
          journeyFiles.includes(journeyFileOf(journey.id)),
        );
        const subjects = Array.from({ length: Math.min(count, hosted.length) }, (_, index) => {
          const journey = hosted[(offset + index) % hosted.length]!;
          return {
            journey: journey.id,
            file: journeyFileOf(journey.id),
            key: `${index.toString(16).padStart(40, "0")}${"ab".repeat(12)}`,
          };
        });
        const aloneBudget = (subject: (typeof subjects)[number], cell: number) =>
          journeyBudgetOf(
            {
              file: subject.file,
              journeys: [{ journey: subject.journey, key: subject.key }],
            },
            cell,
          );
        const finished = finishedUnitsOf(
          records.flatMap((record, index) => {
            const subject = subjects[record.subject % subjects.length]!;
            const cacheKey = journeyRecordKey({
              journeyKey: subject.key,
              cell: record.cell,
              unitKey: index.toString(16).padStart(12, "0"),
              part: 0,
              members: record.batch ? 2 : 1,
            });
            return [
              finishedUnitKey(cacheKey, {
                outcome: record.outcome,
                runs: record.runs,
                runningMs: aloneBudget(subject, record.cell) - (record.short ? 1_000 : 0),
              }),
            ];
          }),
        );
        const planned = journeyAdmission({
          subjects,
          finished,
          costs: new Map(),
          timings: new Map(),
        });
        const units = planned.groups.flatMap((group) => group.units);
        expect(new Set(units.map((unit) => unit.cacheKey)).size).toBe(units.length);
        for (const unit of units) {
          const pools = new Set(
            unit.journeys!.map((member) =>
              journeyPoolOf(declaredJourneys.find((journey) => journey.id === member.journey)!),
            ),
          );
          expect(pools.size).toBe(1);
          if (unit.journeys!.length > 1)
            expect(unit.estimatedMs).toBeLessThanOrEqual(
              unitBudgetOf(unit) + hostedJourneyPrepareMs,
            );
        }
        for (const [index, subject] of subjects.entries()) {
          const mine = records.filter((record) => record.subject % subjects.length === index);
          const cells = [0, 1, 2, 3, 4, 5].map((cell) => {
            const here = mine.filter((record) => record.cell === cell);
            const passed = here
              .filter((record) => record.outcome === "passed")
              .reduce((sum, record) => sum + record.runs, 0);
            const solo = here.filter(
              (record) => record.outcome === "unfinishable" && !record.batch,
            );
            return {
              cell,
              failed: here.some((record) => record.outcome === "failed"),
              unfinishable: solo.some((record) => !record.short),
              alone:
                solo.length > 0 ||
                here.some((record) => record.outcome === "unfinishable" && record.batch),
              remaining: Math.max(0, journeyRunsPerCell - passed),
            };
          });
          const state = cells.some((cell) => cell.failed)
            ? "failed"
            : cells.some((cell) => cell.unfinishable)
              ? "unfinishable"
              : cells.every((cell) => cell.remaining === 0)
                ? "reused"
                : "pending";
          const plan = planned.plans.find((entry) => entry.key === subject.key)!;
          expect(plan.state).toBe(state);
          expect(plan.journey).toBe(subject.journey);
          for (const cell of cells) {
            const containing = units.filter(
              (unit) =>
                unit.cell === cell.cell &&
                unit.journeys!.some((member) => member.key === subject.key),
            );
            const open =
              state === "pending" && !cell.failed && !cell.unfinishable && cell.remaining > 0;
            if (!open) {
              expect(containing).toEqual([]);
              continue;
            }
            expect(containing.reduce((sum, unit) => sum + unit.runs, 0)).toBeGreaterThanOrEqual(
              cell.remaining,
            );
            if (cell.alone) for (const unit of containing) expect(unit.journeys).toHaveLength(1);
          }
        }
      }),
  ),
  "admission-runs-each-own-seed": property(
    {
      unit: Schema.String.check(Schema.isMinLength(1)),
      other: Schema.String.check(Schema.isMinLength(1)),
      runs: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 300 })),
      inherited: Schema.optional(Schema.String),
    },
    ({ unit, other, runs, inherited }) =>
      Effect.sync(() => {
        const seeds = Array.from({ length: runs }, (_, run) => admissionRunSeed(unit, run));
        expect(new Set(seeds).size).toBe(runs);
        for (const seed of seeds) expect(seed >= 0 && seed < 2 ** 31).toBe(true);
        expect(Array.from({ length: runs }, (_, run) => admissionRunSeed(unit, run))).toEqual(
          seeds,
        );
        if (other !== unit)
          expect(
            Array.from({ length: runs }, (_, run) => admissionRunSeed(other, run)),
          ).not.toEqual(seeds);
        const note = admissionSeedNote({ unitKey: unit, replay: undefined, inherited });
        if (inherited !== undefined)
          expect(note).toContain(`LAB_SEED=${inherited} from the environment is ignored`);
      }),
  ),
  "pull-request-base-is-the-base-as-merged": property(
    {
      forkAt: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
      baseAdvanced: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })),
      headCommits: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
    },
    ({ forkAt, baseAdvanced, headCommits }) =>
      Effect.sync(() => {
        const parents = new Map<string, ReadonlyArray<string>>();
        const sha = (name: string) => name.padEnd(40, "0");
        const trunk = Array.from({ length: forkAt + baseAdvanced + 1 }, (_, index) =>
          sha(`b${index}`),
        );
        trunk.forEach((commit, index) =>
          parents.set(commit, index === 0 ? [] : [trunk[index - 1]!]),
        );
        const fork = trunk[forkAt]!;
        const branch = Array.from({ length: headCommits }, (_, index) => sha(`h${index}`));
        branch.forEach((commit, index) =>
          parents.set(commit, [index === 0 ? fork : branch[index - 1]!]),
        );
        const tip = trunk.at(-1)!;
        const head = branch.at(-1)!;
        const merge = sha("m");
        parents.set(merge, [tip, head]);
        const ancestors = (commit: string): ReadonlySet<string> => {
          const seen = new Set<string>();
          const walk = (at: string) => {
            if (seen.has(at)) return;
            seen.add(at);
            for (const parent of parents.get(at) ?? []) walk(parent);
          };
          walk(commit);
          return seen;
        };
        const history: History = {
          commit: (revision) => revision,
          parentsOf: (commit) => parents.get(commit) ?? [],
          mergeBase: (left, right) => {
            const mine = ancestors(right);
            return trunk
              .toReversed()
              .find((commit) => ancestors(left).has(commit) && mine.has(commit))!;
          },
        };
        const resolved = resolveCommitsIn(history, merge, { kind: "merge-commit" });
        expect(resolved).toEqual({ head, base: tip, tested: merge });
      }),
  ),
  "generated-data-is-not-harness": property(
    {
      changed: Schema.Array(
        Schema.Literals([
          "journeys/src/generated/behaviors.ts",
          "journeys/src/features/skills/read-skills.ts",
          "journeys/test/__journeys__/other.web/listed.aria.yml",
          "journeys/scripts/features.ts",
          "journeys/scripts/base.ts",
          "lab/src/implementation/cli.ts",
          "journeys/src/implementation/harness.ts",
        ]),
      ).check(Schema.isBetweenLength(1, 5)),
    },
    ({ changed }) =>
      Effect.sync(() => {
        const plan = planJourneys({
          kind: "pull-request",
          changes: [...new Set(changed)].map((path) => ({ status: "M", path })),
          productDirectories: [],
          contract: { features: new Map(), unattributed: [] },
          journeys: [web, skills],
        });
        const machinery = changed.some(
          (path) =>
            path.startsWith("lab/") ||
            path.startsWith("journeys/src/implementation/") ||
            path === "journeys/scripts/base.ts",
        );
        expect(plan.shared.length > 0).toBe(machinery);
        expect(
          admissionInputs.journeys.some((input) =>
            "journeys/src/generated/behaviors.ts".startsWith(input),
          ),
        ).toBe(false);
      }),
  ),
  "tests-and-breaks-are-not-product-code": property(
    {
      changed: Schema.Array(
        Schema.Literals([
          "apps/local/server/test/mcp-skills-extension.test.ts",
          "apps/local/server/test/breaks/local-mcp.executor-skills-first.patch",
          "apps/local/server/test/breaks/local-mcp.executor-skills-first.json",
          "apps/hosted/cloud/test/rate-limit.test.ts",
          "packages/ui/src/button.ts",
          "apps/hosted/cloud/src/server.ts",
          "apps/hosted/cloud/test/hosted/sign-in.test.ts",
        ]),
      ).check(Schema.isBetweenLength(1, 7)),
    },
    ({ changed }) =>
      Effect.sync(() => {
        const paths = [...new Set(changed)];
        const plan = planJourneys({
          kind: "pull-request",
          changes: paths.map((path) => ({ status: "M", path })),
          productDirectories: ["apps/local/server", "packages/ui"],
          hostedDirectories: ["apps/hosted/cloud"],
          contract: { features: new Map(), unattributed: [] },
          journeys: [web, skills],
        });
        const localProduct = paths.includes("packages/ui/src/button.ts");
        expect(plan.shared.length > 0).toBe(localProduct);
        const hosted = planHosted({
          kind: "pull-request",
          paths,
          productDirectories: ["apps/hosted/cloud"],
        });
        expect(hosted.planned).toBe(
          paths.includes("apps/hosted/cloud/src/server.ts") ||
            paths.includes("apps/hosted/cloud/test/hosted/sign-in.test.ts"),
        );
      }),
  ),
  "late-verdict-names-its-cause": property(
    {
      peers: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 40 })),
      setupMs: Schema.Int.check(Schema.isBetween({ minimum: 5_000, maximum: 15_000 })),
      journeysMs: Schema.Int.check(Schema.isBetween({ minimum: 60_000, maximum: 150_000 })),
      slowSetupMs: Schema.Int.check(Schema.isBetween({ minimum: 60_000, maximum: 200_000 })),
      verdictAfterMs: Schema.Int.check(Schema.isBetween({ minimum: 100_000, maximum: 500_000 })),
    },
    ({ peers, setupMs, journeysMs, slowSetupMs, verdictAfterMs }) =>
      Effect.sync(() => {
        const pushed = Date.parse("2026-11-26T18:00:00.000Z");
        const at = (ms: number) => new Date(pushed + ms).toISOString();
        const job = (name: string, setup: number, journeys: number) => ({
          name,
          runner: null,
          createdAt: at(30_000),
          startedAt: at(35_000),
          completedAt: at(35_000 + setup + journeys),
          conclusion: "success",
          steps: [
            {
              name: "Run ./.github/actions/gate-setup",
              startedAt: at(35_000),
              completedAt: at(35_000 + setup),
              conclusion: "success",
            },
            {
              name: "Journeys",
              startedAt: at(35_000 + setup),
              completedAt: at(35_000 + setup + journeys),
              conclusion: "success",
            },
          ],
        });
        const slow = job("journeys after 99 cloud", slowSetupMs, journeysMs);
        const timeline = {
          runCreatedAt: at(5_000),
          headCommitAt: null,
          pushedAt: at(0),
          readAt: at(verdictAfterMs),
          jobs: [
            ...Array.from({ length: peers }, (_, index) =>
              job(`journeys after ${index} local`, setupMs, journeysMs + 20_000),
            ),
            slow,
          ],
        };
        const cause = lateCause({ timeline, decidedAt: pushed + verdictAfterMs, limitMs: 300_000 });
        if (verdictAfterMs <= 300_000) {
          expect(cause).toBeUndefined();
          return;
        }
        expect(cause).toContain(`${Math.round(verdictAfterMs / 1000)} s after the push`);
        const last = timeline.jobs.reduce((latest, entry) =>
          Date.parse(entry.completedAt) > Date.parse(latest.completedAt) ? entry : latest,
        );
        expect(cause).toContain(last.name);
        if (last === slow) expect(cause).toContain('"Run ./.github/actions/gate-setup"');
      }),
  ),
  "removing-a-journey-leaves-its-neighbours": property(
    {
      journeys: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 5 })),
      removed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
      mention: Schema.Boolean,
    },
    ({ journeys, removed, mention }) =>
      Effect.sync(() => {
        const gone = removed % journeys;
        const ids = Array.from({ length: journeys }, (_, index) => index);
        const sources = (kept: ReadonlyArray<number>) =>
          new Map([
            [
              "journeys/src/journeys/demo.ts",
              kept
                .map(
                  (index) =>
                    `export const j${index} = {\n  id: "demo.j${index}",\n  title: \`journey ${index}${mention ? ` after j${gone}` : ""}\`,\n};\n`,
                )
                .join("\n"),
            ],
            [
              "journeys/test/demo.journey.ts",
              [
                `import { journey } from "../src/implementation/harness.ts";`,
                `import { ${kept.map((index) => `j${index}`).join(", ")} } from "../src/journeys/demo.ts";`,
                "",
                ...kept.map((index) => `journey(j${index}, () => ${index});\n`),
              ].join("\n"),
            ],
          ]);
        const slicesOf = (files: ReadonlyMap<string, string>, later: boolean) =>
          journeySlices({
            file: "journeys/test/demo.journey.ts",
            read: (path) => files.get(path),
            covered: (path) => path.startsWith("journeys/src/implementation/"),
            journeysNamed: (module, exported) =>
              module === "journeys/src/journeys/demo.ts" &&
              /^j\d+$/u.test(exported) &&
              exported !== `j${gone}`
                ? [`demo.${exported}`]
                : undefined,
            declarationsFrom: later ? "a later tree" : "this tree",
          });
        const kept = ids.filter((index) => index !== gone);
        const before = slicesOf(sources(ids), true);
        const after = slicesOf(sources(kept), false);
        for (const index of kept)
          expect(JSON.stringify(before.get(`demo.j${index}`))).toBe(
            JSON.stringify(after.get(`demo.j${index}`)),
          );
      }),
  ),
  "verdict-follows-the-plan": property(
    {
      checks: Schema.Array(Schema.Literals(["passed", "failed", "skipped"])).check(
        Schema.isBetweenLength(0, 3),
      ),
      planned: Schema.Boolean,
      hasPlan: Schema.Boolean,
      proofCode: Schema.Boolean,
    },
    ({ checks, planned, hasPlan, proofCode }) =>
      Effect.sync(() => {
        const plan: ManifestPlan = {
          considered: 9,
          planned: planned ? [{ journey: "browse-apps.web", expectedChanged: [] }] : [],
          notAffected: 0,
          proofCode: {
            touched: proofCode,
            paths: proofCode ? ["ci/src/commands/gate.ts"] : [],
            pathCount: proofCode ? 1 : 0,
          },
        };
        const listed: ReadonlyArray<Check> = checks.map((status, index) => ({
          name: `check ${index}`,
          status,
        }));
        const expected = checks.includes("failed")
          ? "fail"
          : hasPlan && !planned && checks.length > 0 && !checks.includes("skipped") && !proofCode
            ? "pass"
            : "inconclusive";
        expect(verdictOf([], listed, hasPlan ? plan : undefined, proofCode)).toBe(expected);
      }),
  ),
  "flake-recorded-on-disagreement": property(
    {
      recorded: Schema.Literals(["passed", "failed"]),
      observed: Schema.Literals(["passed", "failed"]),
      recordedFailures: Schema.Array(Schema.Literals(["one", "two", "three"])).check(
        Schema.isBetweenLength(0, 3),
      ),
      observedFailures: Schema.Array(Schema.Literals(["one", "two", "three"])).check(
        Schema.isBetweenLength(0, 3),
      ),
    },
    ({ recorded, observed, recordedFailures, observedFailures }) =>
      Effect.sync(() => {
        const before = [...new Set(recordedFailures)];
        const after = [...new Set(observedFailures)];
        const known: KnownResult = {
          schema: "executor-gate-known/v1",
          step: Schema.decodeSync(StepId)("test"),
          key: "k",
          outcome: recorded,
          durationMs: 1,
          commit: "c".repeat(40),
          recordedAt: "recorded",
          tests: summary(before),
        };
        const step: StepResult = {
          id: Schema.decodeSync(StepId)("test"),
          title: "tests",
          group: "tests",
          outcome: observed,
          startedAtMs: 0,
          durationMs: 1,
          inputs: { key: "k", fineKey: "k", fineWouldReuse: false },
          reproduce: "bun run test",
        };
        const event = flakeEventOf({
          commit: "d".repeat(40),
          tree: "e".repeat(40),
          step,
          observedTests: summary(after),
          recorded: known,
          runUrl: undefined,
          observedAt: "now",
        });
        const differing = [...before, ...after]
          .filter((name) => before.includes(name) !== after.includes(name))
          .toSorted();
        expect(event === undefined).toBe(recorded === observed && differing.length === 0);
        if (event !== undefined) {
          expect(event.requirement).toBe("flaky-tests");
          expect(event.tests.map((test) => test.name).toSorted()).toEqual(differing);
        }
      }),
  ),
  "contract-diff-bounded-in-manifest": property(
    {
      surfaces: Schema.Array(
        Schema.Struct({
          added: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
          removed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
        }),
      ).check(Schema.isBetweenLength(0, 6)),
    },
    ({ surfaces }) =>
      Effect.sync(() => {
        const lines = (count: number, prefix: string) =>
          Array.from({ length: count }, (_, index) => `${prefix} ${index}`);
        const summarized = summarizeContractDiff(
          {
            root: "surface",
            base: commit("a".repeat(40)),
            head: commit("b".repeat(40)),
            surfaces: surfaces.map((surface, index) => ({
              surface: `http/surface-${index}`,
              added: lines(surface.added, "GET /new"),
              removed: lines(surface.removed, "GET /old"),
            })),
          },
          { sha256: "c".repeat(64), bytes: 1 },
        );
        summarized.surfaces.forEach((surface, index) => {
          expect(surface.added.length + surface.removed.length).toBeLessThanOrEqual(30);
          expect(surface.addedCount).toBe(surfaces[index]!.added);
          expect(surface.removedCount).toBe(surfaces[index]!.removed);
        });
        expect(contractDiffTruncated(summarized)).toBe(
          surfaces.some((surface) => surface.added + surface.removed > 30),
        );
        expect(summarized.file?.path).toBe("contract-diff.json");
      }),
  ),
  "only-a-recorded-promise-can-be-broken": property(
    {
      recording: Schema.Literals(["kept", "modified", "added"]),
      harnessChanged: Schema.Boolean,
      treeChanged: Schema.Boolean,
      before: Schema.Boolean,
    },
    ({ recording, harnessChanged, treeChanged, before }) =>
      Effect.sync(() => {
        const expected = pairExpectationOf(
          {
            id: "browse-apps.web",
            feature: "apps.browse-apps",
            surface: "local-web",
            file: "journeys/test/browse-apps.journey.ts",
            because: [],
            expectedChanged: recording === "modified" ? ["listed"] : [],
            newRecordings: recording === "added" ? ["listed"] : [],
            harnessChanged,
          },
          "listed",
        );
        expect(expected).toBe(
          recording === "modified"
            ? "changed"
            : recording === "added"
              ? "new"
              : harnessChanged
                ? "open"
                : "unchanged",
        );
        const file = (role: string) => ({
          role,
          path: `evidence/browse-apps.web.listed/${role}.png`,
          sha256: "a".repeat(64),
          bytes: 10,
          mediaType: "image/png",
        });
        const item = {
          id: "browse-apps.web.listed",
          feature: "apps.browse-apps",
          type: "screenshot-pair",
          surface: "web",
          caption: "Listed",
          pair: { expected },
          ...(before
            ? { treeChange: treeChanged ? ("changed" as const) : ("unchanged" as const) }
            : {}),
          status: "passed",
          files: [file("after"), ...(before ? [file("before")] : [])],
        } as const;
        expect(unexpectedChange(item as never)).toBe(
          before && treeChanged && expected === "unchanged",
        );
        expect(evidenceProblems(item as never).includes("no before file")).toBe(
          !before && expected !== "new",
        );
      }),
  ),
  "a-push-to-the-base-plans-no-admission": property(
    {
      kind: Schema.Literals([
        "pull-request",
        "rehearsal",
        "mainline",
        "branch",
        "scheduled",
        "local",
      ]),
      shards: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
    },
    ({ kind, shards }) =>
      Effect.sync(() => {
        const scope = runScopeOf(kind);
        expect(scope.admission).toBe(kind !== "mainline");
        expect([...scope.sides]).toEqual(kind === "mainline" ? ["after"] : ["after", "before"]);
        const steps = journeyStepsOf({
          shards: Array.from({ length: shards }, (_, index) => ({ index })),
          sides: scope.sides,
        });
        expect(steps.length).toBe(shards * scope.sides.length);
        expect(steps.some((step) => step.side === "before")).toBe(
          kind !== "mainline" && shards > 0,
        );
        expect(new Set(steps.map((step) => `${step.side} ${step.shard}`)).size).toBe(steps.length);
      }),
  ),
  "admission-ends-by-the-verdicts-clock": property(
    {
      budgetSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 300 })),
      startsSeconds: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 320 })),
      ).check(Schema.isBetweenLength(1, 6)),
      pushed: Schema.Boolean,
    },
    ({ budgetSeconds, startsSeconds, pushed }) =>
      Effect.sync(() => {
        const pushAt = Date.parse("2026-11-26T20:41:35Z");
        const endsAtMs = pushed ? pushAt + awaitedUnitsEndByMs : undefined;
        const budgetMs = budgetSeconds * 1000;
        const ends = startsSeconds.map((seconds) => {
          const nowMs = pushAt + seconds * 1000;
          const unit = unitDeadlineMs({ budgetMs, endsAtMs, nowMs });
          expect(unit.deadlineMs).toBeDefined();
          const deadlineMs = unit.deadlineMs!;
          expect(deadlineMs).toBeGreaterThanOrEqual(0);
          expect(deadlineMs).toBeLessThanOrEqual(budgetMs);
          if (endsAtMs === undefined) {
            expect(deadlineMs).toBe(budgetMs);
            expect(unit.byClock).toBe(false);
            return undefined;
          }
          expect(nowMs + deadlineMs).toBeLessThanOrEqual(Math.max(nowMs, endsAtMs));
          expect(unit.byClock).toBe(nowMs + budgetMs > endsAtMs);
          if (!unit.byClock) expect(deadlineMs).toBe(budgetMs);
          return unit.byClock ? Math.max(nowMs, endsAtMs) : undefined;
        });
        const cut = ends.filter((end): end is number => end !== undefined);
        const inTime = cut.filter((end) => end === endsAtMs);
        expect(new Set(inTime).size).toBeLessThanOrEqual(1);
      }),
  ),
  "machine-report-records-the-image-wait": property(
    {
      recorded: Schema.Literals([
        "nothing",
        "milliseconds",
        "milliseconds with a newline",
        "not a number",
      ]),
      waitMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600_000 })),
      startedSelfHost: Schema.Boolean,
      environment: Schema.Boolean,
    },
    ({ recorded, waitMs, startedSelfHost, environment }) =>
      Effect.sync(() => {
        const text =
          recorded === "nothing"
            ? undefined
            : recorded === "milliseconds"
              ? String(waitMs)
              : recorded === "milliseconds with a newline"
                ? `${waitMs}\n`
                : "ready";
        const got: { readonly imageWaitMs?: number; readonly imageWaitMissing?: string } =
          imageWaitOf(text, startedSelfHost);
        if (recorded === "milliseconds" || recorded === "milliseconds with a newline")
          expect(got).toEqual({ imageWaitMs: waitMs });
        else if (!startedSelfHost) expect(got).toEqual({});
        else {
          expect(got.imageWaitMs).toBeUndefined();
          expect(got.imageWaitMissing).toContain("self-host image");
        }
        const times: { readonly setupMs?: number; readonly imageWaitMs?: number } = machineTimesOf(
          {
            GATE_JOB_STARTED_AT: "1000",
            ...(environment ? { GATE_IMAGE_WAIT_MS: String(waitMs) } : {}),
          },
          5000,
        );
        expect(times).toEqual({ setupMs: 4000 });
      }),
    { runs: 40 },
  ),
  "pooled-check-fits-a-run": property(
    {
      testsMs: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 }))).check(
        Schema.isBetweenLength(24, 24),
      ),
      cutAfterSeconds: Schema.Int.check(Schema.isBetween({ minimum: 120, maximum: 240 })),
    },
    ({ testsMs, cutAfterSeconds }) =>
      Effect.sync(() => {
        const files =
          "ci/test/release-environments.test.ts,ci/test/release-rules.test.ts,ci/test/remote-machines.test.ts,ci/test/scoreboard-rules.test.ts,ci/test/scoreboard-store.test.ts,ci/test/verdict-rules.test.ts,lab/test/api-transcript.test.ts,lab/test/catalog-feed.test.ts,lab/test/controlled-clock.test.ts,lab/test/egress.test.ts,lab/test/fresh-connections.test.ts,lab/test/handles.test.ts,lab/test/journey-failure.test.ts,lab/test/memory-plan.test.ts,lab/test/normalise.test.ts,lab/test/npm-registry.test.ts,lab/test/oauth-provider.test.ts,lab/test/page-stylesheets.test.ts,lab/test/patched-copy.test.ts,lab/test/published-directory.test.ts,lab/test/sign-in-store.test.ts,lab/test/workerd-archive.test.ts,packages/sdk/test/storage-versions.test.ts,packages/utils/test/url-policy.test.ts".split(
            ",",
          );
        const shaped = files.map((file, index) => ({
          file,
          shape: { totalMs: testsMs[index]!, longestMs: testsMs[index]! },
        }));
        const matrix = admissionMatrix(admissionMachineCpus);
        const fits = (units: ReadonlyArray<AdmissionUnit>) => {
          for (const unit of units) {
            const cell = matrix[unit.cell]!;
            const parallel = cellParallelism(cell, admissionMachineCpus);
            const oneRunMs = unit.estimatedMs / Math.ceil(unit.runs / parallel);
            if (unit.file.includes(admissionFileSeparator))
              expect(oneRunMs).toBeLessThanOrEqual(unitBudgetOf(unit));
          }
        };
        const planned = harnessCheckUnits({ kind: "tests", key: "k", files: shaped });
        fits(planned);
        const starved = matrix.flatMap((cell, index) =>
          cell.load === "cpu-starved" ? [index] : [],
        );
        const withSetup = harnessCheckUnits({
          kind: "tests",
          key: "k",
          files: shaped.map((entry) => ({
            file: entry.file,
            shape: {
              totalMs: entry.shape.totalMs + admissionTestFileSetupMs,
              longestMs: entry.shape.longestMs + admissionTestFileSetupMs,
            },
          })),
        });
        fits(withSetup);
        for (const cell of starved)
          expect(
            withSetup.some(
              (unit) => unit.cell === cell && unit.file === files.join(admissionFileSeparator),
            ),
          ).toBe(false);
        const measured = new Map<string, number>();
        for (const cell of starved)
          for (const [key, ms] of tooBigCosts({
            kind: "tests",
            cell,
            files,
            ranMs: cutAfterSeconds * 1000,
          }))
            measured.set(key, ms);
        const replanned = harnessCheckUnits({ kind: "tests", key: "k", files: shaped, measured });
        fits(replanned);
        for (const cell of starved) {
          const mine = replanned.filter((unit) => unit.cell === cell);
          expect(
            mine.flatMap((unit) => unit.file.split(admissionFileSeparator)).toSorted(),
          ).toEqual(files.toSorted());
          for (const unit of mine) {
            const members = unit.file.split(admissionFileSeparator);
            const total = members.reduce(
              (sum, file) => sum + measured.get(runCostKey("tests", file, cell))!,
              0,
            );
            const fixedMs = runCostMs("tests", matrix[cell]!, { totalMs: 0, longestMs: 0 });
            expect(fixedMs + total - members.length * fixedMs).toBeLessThanOrEqual(
              unitBudgetOf(unit),
            );
            if (members.length === files.length) expect(members.length).toBe(1);
          }
        }
        const localJourneys = declaredJourneys
          .filter((journey) => journey.instance !== "cloud" && journey.instance !== "self-host")
          .slice(0, 6);
        const journeyCell = journeyAdmissionMatrix.findIndex(
          (candidate) => candidate.load === "cpu-starved",
        );
        const journeyItems = localJourneys.map((journey, index) => ({
          journey: journey.id,
          file: journeyFileOf(journey.id),
          key: `j-${index}`,
          runs: 10,
          alone: false,
        }));
        const cutBudget = journeyBudgetOf(
          {
            file: [...new Set(journeyItems.map((item) => item.file))].toSorted().join(","),
            journeys: journeyItems.map((item) => ({ journey: item.journey, key: item.key })),
          },
          journeyCell,
        );
        const cutJourneys = tooBigCosts({
          kind: "journeys",
          cell: journeyCell,
          files: [...new Set(journeyItems.map((item) => item.file))],
          journeys: journeyItems.map((item) => item.journey),
          ranMs: Math.max(cutBudget, cutAfterSeconds * 1000),
        });
        expect(cutJourneys.map(([key]) => key)).toEqual(
          journeyItems.map((item) => journeyCostKey(item.journey, journeyCell)),
        );
        const splitJourneys = journeyBatchUnits({
          items: journeyItems,
          cell: journeyCell,
          costs: new Map(cutJourneys),
          timings: new Map(),
          unitKeyOf: (batch) => batch.map((member) => member.journey).join(","),
        });
        expect(splitJourneys.length).toBeGreaterThan(1);
        for (const unit of splitJourneys)
          expect(unit.journeys!.length).toBeLessThan(journeyItems.length);
        expect(
          [
            ...new Set(
              splitJourneys.flatMap((unit) => unit.journeys!.map((member) => member.journey)),
            ),
          ].toSorted(),
        ).toEqual(journeyItems.map((item) => item.journey).toSorted());
      }),
  ),
  "machines-finish-by-the-verdicts-clock": property(
    {
      journeys: Schema.Array(
        Schema.Struct({
          pool: Schema.Literals(["local", "cloud", "self-host"]),
          file: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
          headSeconds: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 60 })),
          baseSeconds: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 60 })),
        }),
      ).check(Schema.isBetweenLength(1, 60)),
      costs: Schema.Array(
        Schema.Struct({
          startSeconds: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 60 })),
          setupSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 25 })),
          fixedSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 110 })),
        }),
      ).check(Schema.isBetweenLength(6, 6)),
    },
    ({ journeys, costs }) =>
      Effect.sync(() => {
        const pools = ["local", "cloud", "self-host"] as const;
        const sides = ["after", "before"] as const;
        const pushedAt = Date.parse("2026-11-26T20:41:35Z");
        const iso = (ms: number) => new Date(ms).toISOString();
        const items = journeys.map((journey, index) => ({
          journey: `j${index}`,
          file: `journeys/test/f${journey.file}.journey.ts`,
          pool: journey.pool,
          estimatedMs: journey.headSeconds * 1000,
          beforeMs: journey.baseSeconds * 1000,
        }));
        const chosen = (pool: (typeof pools)[number], side: (typeof sides)[number]) =>
          costs[pools.indexOf(pool) * 2 + sides.indexOf(side)]!;
        const runs: Array<JourneySideRun> = [];
        const jobs: Array<Timeline["jobs"][number]> = [];
        pools.forEach((pool, poolIndex) => {
          const mine = items.filter((item) => item.pool === pool);
          if (mine.length === 0) return;
          for (const side of sides) {
            const cost = chosen(pool, side);
            const durations = mine.map((item) =>
              side === "after" ? item.estimatedMs : item.beforeMs,
            );
            const chains = new Map<string, number>();
            mine.forEach((item, index) =>
              chains.set(item.file, (chains.get(item.file) ?? 0) + durations[index]!),
            );
            const workers = pool === "cloud" ? 2 : 4;
            const wallMs = Math.max(
              durations.reduce((sum, ms) => sum + ms, 0) / workers,
              ...chains.values(),
            );
            const started = pushedAt + cost.startSeconds * 1000;
            const stepStarted = started + cost.setupSeconds * 1000;
            const stepEnded = stepStarted + cost.fixedSeconds * 1000 + wallMs;
            jobs.push({
              name: `journeys ${side} ${poolIndex} ${pool}`,
              runner: null,
              createdAt: iso(started),
              startedAt: iso(started),
              completedAt: iso(stepEnded),
              conclusion: "success",
              steps: [
                {
                  name: "Journeys",
                  startedAt: iso(stepStarted),
                  completedAt: iso(stepEnded),
                  conclusion: "success",
                },
              ],
            });
            runs.push({
              side,
              shard: poolIndex,
              commit: "a".repeat(40),
              files: [],
              isolation: "loopback-only namespace",
              buildMs: 0,
              runMs: 0,
              overlays: [],
              replay: "",
              outcomes: mine.map((item, index) => ({
                journey: item.journey,
                file: item.file,
                status: "passed" as const,
                durationMs: durations[index]!,
                checkpoints: [],
              })),
            });
          }
        });
        const measured = measuredMachineCosts({
          timeline: {
            runCreatedAt: iso(pushedAt),
            headCommitAt: null,
            pushedAt: iso(pushedAt),
            readAt: iso(pushedAt),
            jobs,
          },
          runs,
        });
        for (const pool of pools)
          for (const side of sides) {
            if (!items.some((item) => item.pool === pool)) continue;
            const cost = chosen(pool, side);
            const got = measured[pool]![side]!;
            expect(got.startMs).toBe(cost.startSeconds * 1000);
            expect(got.setupMs).toBe(cost.setupSeconds * 1000);
            expect(Math.abs(got.fixedMs - cost.fixedSeconds * 1000)).toBeLessThanOrEqual(1);
          }
        const shards = shardJourneys(items, measured, sides);
        expect(shards.flatMap((shard) => shard.journeys).toSorted()).toEqual(
          items.map((item) => item.journey).toSorted(),
        );
        for (const pool of pools) {
          const mine = shards.filter((shard) => (shard.pool ?? "local") === pool);
          const count = items.filter((item) => item.pool === pool).length;
          if (mine.length === Math.min(16, count)) continue;
          for (const shard of mine)
            for (const side of sides) {
              const members = items.filter((item) => shard.journeys.includes(item.journey));
              expect(
                measured[pool]![side]!.startMs + plannedMachineMs(members, pool, side, measured),
              ).toBeLessThanOrEqual(workEndsByMs + 1);
            }
        }
      }),
  ),
  "inputs-job-is-said-not-judged": property(
    {
      conclusion: Schema.Literals([
        "success",
        "failure",
        "cancelled",
        "skipped",
        "running",
        "absent",
      ]),
      failedStep: Schema.Boolean,
    },
    ({ conclusion, failedStep }) =>
      Effect.sync(() => {
        const at = "2026-11-26T20:41:40Z";
        const timeline: Timeline = {
          runCreatedAt: at,
          headCommitAt: null,
          readAt: at,
          jobs:
            conclusion === "absent"
              ? []
              : [
                  {
                    name: "inputs",
                    runner: null,
                    createdAt: at,
                    startedAt: at,
                    completedAt: conclusion === "running" ? null : at,
                    conclusion: conclusion === "running" ? null : conclusion,
                    steps: [
                      {
                        name: "Save the package cache",
                        startedAt: at,
                        completedAt: at,
                        conclusion: failedStep ? "failure" : "success",
                      },
                    ],
                  },
                ],
        };
        const note = inputsNoteOf(timeline);
        expect(note !== undefined).toBe(conclusion === "failure" || conclusion === "cancelled");
        if (note === undefined) return;
        expect(note).toContain("does not change the verdict");
        if (conclusion === "failure" && failedStep)
          expect(note).toContain('"Save the package cache"');
      }),
  ),
  "machines-start-after-the-plan": property(
    {
      runs: Schema.Array(
        Schema.Struct({
          setupSeconds: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 25 })),
          fixedSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 90 })),
          pickupSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 })),
        }),
      ).check(Schema.isBetweenLength(1, 9)),
      plannedSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 60 })),
      journeySeconds: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 40 })),
      ).check(Schema.isBetweenLength(1, 40)),
    },
    ({ runs, plannedSeconds, journeySeconds }) =>
      Effect.sync(() => {
        let history: MachineHistory = {};
        for (const run of runs)
          history = recordMachineRun(history, {
            local: {
              after: {
                startMs: 30_000,
                setupMs: run.setupSeconds * 1000,
                fixedMs: run.fixedSeconds * 1000,
                pickupMs: run.pickupSeconds * 1000,
              },
            },
          });
        const kept = runs.slice(-machineHistoryRuns);
        expect(history.local!.after!.length).toBe(kept.length);
        const cost = machineCostsOf(history).local!.after!;
        expect(cost.fixedMs).toBe(Math.max(...kept.map((run) => run.fixedSeconds)) * 1000);
        expect(cost.setupMs).toBe(Math.max(...kept.map((run) => run.setupSeconds)) * 1000);
        expect(cost.pickupMs).toBe(Math.max(...kept.map((run) => run.pickupSeconds)) * 1000);
        const items = journeySeconds.map((seconds, index) => ({
          journey: `j${index}`,
          file: `journeys/test/f${index % 9}.journey.ts`,
          pool: "local" as const,
          estimatedMs: seconds * 1000,
        }));
        const costs = machineCostsOf(history);
        const plannedAtMs = plannedSeconds * 1000;
        const shards = shardJourneys(items, costs, ["after"], shardLimits, plannedAtMs);
        if (shards.length < Math.min(shardLimits.maxShards, items.length))
          for (const shard of shards) {
            const members = items.filter((item) => shard.journeys.includes(item.journey));
            expect(
              plannedAtMs + cost.pickupMs! + plannedMachineMs(members, "local", "after", costs),
            ).toBeLessThanOrEqual(workEndsByMs + 1);
          }
        const later = shardJourneys(items, costs, ["after"], shardLimits, plannedAtMs + 15_000);
        expect(later.length).toBeGreaterThanOrEqual(shards.length);
      }),
  ),
  "stale-costs-get-a-margin": property(
    {
      keys: Schema.Array(Schema.Literals(["old", "new"])).check(Schema.isBetweenLength(1, 7)),
      fixedSeconds: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 80 })),
      journeySeconds: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 40 })),
      ).check(Schema.isBetweenLength(1, 40)),
    },
    ({ keys, fixedSeconds, journeySeconds }) =>
      Effect.sync(() => {
        let history: MachineHistory = {};
        for (const key of keys)
          history = recordMachineRun(
            history,
            {
              local: {
                after: {
                  startMs: 30_000,
                  setupMs: 10_000,
                  fixedMs: fixedSeconds * 1000,
                  pickupMs: 5_000,
                },
              },
            },
            key,
          );
        const kept = keys.slice(-machineHistoryRuns);
        const costs = machineCostsOf(history, "new");
        const stale = kept.every((key) => key !== "new");
        expect(costs.local!.after!.stale === true).toBe(stale);
        const items = journeySeconds.map((seconds, index) => ({
          journey: `j${index}`,
          file: `journeys/test/f${index % 9}.journey.ts`,
          pool: "local" as const,
          estimatedMs: seconds * 1000,
        }));
        const plannedAtMs = 20_000;
        const unseen = machineCostsOf(history, "a harness no run was measured under");
        expect(unseen.local!.after!.stale).toBe(true);
        const plain = machineCostsOf(history).local!.after!;
        const startMs = plannedAtMs + plain.pickupMs!;
        expect(journeyWallBudgetMs(unseen.local!.after!, plannedAtMs)).toBeCloseTo(
          (workEndsByMs - startMs - plain.setupMs - plain.fixedMs * (1 + staleCostMargin)) /
            (1 + staleCostMargin),
        );
        if (!stale)
          expect(journeyWallBudgetMs(plain, plannedAtMs)).toBe(
            workEndsByMs - startMs - plain.setupMs - plain.fixedMs,
          );
        const shards = shardJourneys(items, unseen, ["after"], shardLimits, plannedAtMs);
        const fresh = shardJourneys(
          items,
          machineCostsOf(history),
          ["after"],
          shardLimits,
          plannedAtMs,
        );
        expect(shards.length).toBeGreaterThanOrEqual(fresh.length);
        if (shards.length >= Math.min(shardLimits.maxShards, items.length)) return;
        const cost = unseen.local!.after!;
        for (const shard of shards) {
          const members = items.filter((item) => shard.journeys.includes(item.journey));
          const wall =
            plannedMachineMs(members, "local", "after", unseen) - cost.setupMs - cost.fixedMs;
          expect(
            plannedAtMs +
              cost.pickupMs! +
              cost.setupMs +
              (cost.fixedMs + wall) * (1 + staleCostMargin),
          ).toBeLessThanOrEqual(workEndsByMs + 1);
        }
      }),
  ),
  "a-sample-admits-one-of-each": property(
    {
      picks: Schema.Array(
        Schema.Struct({
          what: Schema.Literals(["tests", "hosted", "local", "cloud", "self-host", "harness"]),
          cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
          estimatedSeconds: Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: 300 })),
        }),
      ).check(Schema.isBetweenLength(1, 30)),
    },
    ({ picks }) =>
      Effect.sync(() => {
        const of = (instance: string | undefined) =>
          declaredJourneys.find((journey) => journey.instance === instance)!;
        const journeyFor = {
          local: of(undefined),
          cloud: of("cloud"),
          "self-host": of("self-host"),
        };
        const files = picks.map((pick, index) => {
          const kind =
            pick.what === "hosted"
              ? "hosted"
              : pick.what === "tests" || pick.what === "harness"
                ? "tests"
                : "journeys";
          const journey =
            kind === "journeys"
              ? journeyFor[pick.what as "local" | "cloud" | "self-host"]
              : undefined;
          const unit = {
            kind,
            file: journey === undefined ? `f${index}.test.ts` : journeyFileOf(journey.id),
            key: `k${index}`,
            cell: pick.cell,
            part: 0,
            runs: 1,
            estimatedMs: pick.estimatedSeconds * 1000,
            cacheKey: `gate-adm-v2-${kind}-k${index}-c${pick.cell}-p0` as string,
            ...(journey === undefined
              ? {}
              : { journeys: [{ journey: journey.id, key: `k${index}` }] }),
          } as const;
          return {
            kind,
            file: pick.what === "harness" ? `harness:${kind}` : unit.file,
            key: `k${index}`,
            units: [unit],
          } as const;
        });
        const scheduled = scheduleAdmission(files, new Map(), 48, true, true);
        const picked = [...scheduled.units.now, ...scheduled.units.later];
        const harness = new Set(
          files
            .filter((entry) => entry.file.startsWith("harness:"))
            .flatMap((entry) => entry.units.map((unit) => unit.cacheKey)),
        );
        const slotOf = (unit: (typeof picked)[number]) =>
          `${sampleClassOf(unit, harness.has(unit.cacheKey))} ${sampleLoadOf(unit)}`;
        const slots = new Set(files.flatMap((entry) => entry.units.map(slotOf)));
        const all = files.flatMap((entry) => entry.units);
        const firstOfSlot = new Map<string, (typeof all)[number]>();
        for (const unit of all)
          if (!firstOfSlot.has(slotOf(unit))) firstOfSlot.set(slotOf(unit), unit);
        const plannedMemory = (unit: (typeof all)[number]) => {
          const memory = unitMemoryOf(
            unit,
            journeyAdmissionMatrix[unit.cell]!,
            admissionMachineCpus,
          );
          return memory === undefined ? 0 : memory.shareMb * Math.max(1, memory.runsAtOnce);
        };
        const largest = all
          .filter((unit) => unit.kind === "journeys")
          .toSorted((left, right) => plannedMemory(right) - plannedMemory(left))[0];
        const expected = new Set([
          ...firstOfSlot.values(),
          ...(largest === undefined ? [] : [largest]),
        ]);
        expect(picked.length).toBe(expected.size);
        expect(new Set(picked.map(slotOf)).size).toBe(slots.size);
        expect(scheduled.units.deferred).toBe(files.length - picked.length);
        for (const unit of scheduled.units.now)
          expect(unit.estimatedMs).toBeLessThanOrEqual(unitBudgetOf(unit));
      }),
  ),
  "starts-are-priced-from-measurement": property(
    {
      measured: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: 130 })),
      ).check(Schema.isBetweenLength(0, 8)),
      runs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
      journeySeconds: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 90 })),
    },
    ({ measured, runs, journeySeconds }) =>
      Effect.sync(() => {
        const journey = declaredJourneys.find((candidate) => candidate.instance === "cloud")!;
        const cell = journeyAdmissionMatrix.findIndex(
          (candidate) => candidate.load === "cpu-starved",
        );
        const shape = {
          kind: "journeys" as const,
          file: journeyFileOf(journey.id),
          journeys: [{ journey: journey.id, key: "k" }],
        };
        const starts = recordProductStarts(
          new Map(),
          measured.map((seconds) => [productStartKey(["cloud"], cell), seconds * 1000] as const),
        );
        const startMs = startMsOf(shape, cell, starts);
        if (measured.length === 0) expect(startMs).toBe(unmeasuredStartMs.cloud);
        else expect(startMs).toBe(Math.max(...measured.slice(-5)) * 1000);
        expect(startMsOf(shape, cell, new Map())).toBeGreaterThan(52_000);
        const runMs = startMs + journeySeconds * 1000;
        const timing = { parallel: 2, runMs, startMs, oneAtATime: true };
        expect(unitWallMs({ ...timing, runs })).toBeGreaterThanOrEqual(
          runs * startMs + journeySeconds * 1000,
        );
        const fit = runsThatFit({ ...timing, most: runs, budgetMs: 240_000 });
        expect(fit).toBeGreaterThanOrEqual(1);
        if (fit > 1) expect(unitWallMs({ ...timing, runs: fit })).toBeLessThanOrEqual(240_000);
        const units = journeyBatchUnits({
          items: [
            { journey: journey.id, file: journeyFileOf(journey.id), key: "k", runs, alone: true },
          ],
          cell,
          costs: new Map([[`journey ${journey.id} ${cell}`, journeySeconds * 1000]]),
          timings: new Map(),
          starts,
          unitKeyOf: () => "u",
        });
        expect(units.reduce((sum, unit) => sum + unit.runs, 0)).toBe(runs);
        for (const unit of units)
          if (unit.runs > 1) expect(unit.estimatedMs).toBeGreaterThanOrEqual(unit.runs * startMs);
      }),
  ),
  "a-memory-refusal-is-never-a-failed-run": property(
    { code: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })) },
    ({ code }) =>
      Effect.sync(() => {
        const end = journeyRunEndOf(code).kind;
        expect(end).toBe(
          code === 0 ? "passed" : code === memoryRefusalExitCode ? "refused for memory" : "failed",
        );
        expect(journeyRunEndOf(memoryRefusalExitCode).kind).not.toBe("failed");
      }),
  ),
  "plan-and-command-agree-on-memory": property(
    {
      pool: Schema.Literals(["local", "cloud", "self-host"]),
      members: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 })),
      cell: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
    },
    ({ pool, members, cell }) =>
      Effect.sync(() => {
        const inPool = declaredJourneys.filter((journey) =>
          pool === "local"
            ? journey.instance !== "cloud" && journey.instance !== "self-host"
            : journey.instance === pool,
        );
        const items = inPool.slice(0, members).map((journey) => ({
          journey: journey.id,
          file: journeyFileOf(journey.id),
          key: `k-${journey.id}`,
          runs: 50,
          alone: false,
        }));
        const units = journeyBatchUnits({
          items,
          cell,
          costs: new Map(items.map((item) => [journeyCostKey(item.journey, cell), 2_000])),
          timings: new Map(),
          unitKeyOf: (batch) => batch.map((member) => member.journey).join(","),
        });
        const matrixCell = journeyAdmissionMatrix[cell]!;
        for (const unit of units) {
          const commandShape = { kind: unit.kind, file: unit.file, journeys: unit.journeys! };
          expect(unitParallelism(commandShape, matrixCell, admissionMachineCpus)).toBe(
            unit.runsAtOnce,
          );
          const memory = unitMemoryOf(commandShape, matrixCell, admissionMachineCpus)!;
          expect(memory.runsAtOnce).toBeGreaterThanOrEqual(1);
          expect(unit.runsAtOnce! * memory.shareMb).toBeLessThanOrEqual(
            admissionMachineMemoryMb - admissionMemoryReserveMb,
          );
        }
      }),
  ),
  "the-schedule-can-change-mid-admission": property(
    {
      passed: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 }))).check(
        Schema.isBetweenLength(6, 6),
      ),
      required: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
      budgets: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 }))).check(
        Schema.isBetweenLength(2, 2),
      ),
    },
    ({ passed, required, budgets }) =>
      Effect.sync(() => {
        const schedule = "ci/src/contracts/admission-schedule.ts";
        const covers = (path: string) =>
          schedule === path || schedule.startsWith(path.endsWith("/") ? path : `${path}/`);
        expect(journeyHarnessPaths.some(covers)).toBe(false);
        for (const kind of ["tests", "hosted", "journeys"] as const)
          expect(admissionInputs[kind].filter(covers)).toEqual([]);
        const journey = declaredJourneys.find(
          (candidate) => candidate.instance !== "cloud" && candidate.instance !== "self-host",
        )!;
        const key = "a".repeat(64);
        const finished = finishedUnitsOf(
          passed.flatMap((runs, cell) =>
            runs === 0
              ? []
              : [
                  `${journeyRecordKey({ journeyKey: key, cell, unitKey: `u${cell}`, part: 0, members: 1 })}--passed--r${runs}`,
                ],
          ),
        );
        const subject = { journey: journey.id, file: journeyFileOf(journey.id), key };
        const plan = journeyAdmission({
          subjects: [subject],
          finished,
          costs: new Map(),
          timings: new Map(),
          runsPerCell: required,
        });
        const units = plan.groups.flatMap((group) => group.units);
        for (let cell = 0; cell < 6; cell += 1)
          expect(
            units.filter((unit) => unit.cell === cell).reduce((sum, unit) => sum + unit.runs, 0),
          ).toBe(Math.max(0, required - passed[cell]!));
        expect(plan.plans[0]!.state).toBe(
          passed.every((runs) => runs >= required) ? "reused" : "pending",
        );
        const [first, second] = budgets.map((budget) =>
          scheduleAdmission(plan.groups, finished, budget),
        );
        expect(first!.plans).toEqual(second!.plans);
        for (const [index, schedule] of [first!, second!].entries())
          expect(schedule.units.now.length + schedule.units.later.length).toBeLessThanOrEqual(
            budgets[index]!,
          );
      }),
  ),
  "failed-admission-clears-on-new-commit": property(
    {
      commitA: Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}$/u)),
      commitB: Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}$/u)),
      failedRuns: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
      includeLegacy: Schema.Boolean,
    },
    ({ commitA, commitB, failedRuns, includeLegacy }) =>
      Effect.gen(function* () {
        const shaA = `${commitA}${"0".repeat(32)}`;
        const shaB = `${commitA === commitB ? `${commitB.slice(0, 7)}${commitB[7] === "a" ? "b" : "a"}` : commitB}${"1".repeat(32)}`;
        const units = unitsOfFile("tests", "a.test.ts", "k".repeat(64), {
          totalMs: 2_000,
          longestMs: 2_000,
        });
        const unfinishableUnits = unitsOfFile("tests", "b.test.ts", "u".repeat(64), {
          totalMs: 2_000,
          longestMs: 2_000,
        });
        const [first, second, third] = units;
        const [unfinishableUnit] = unfinishableUnits;
        expect(first).toBeDefined();
        expect(second).toBeDefined();
        expect(third).toBeDefined();
        expect(unfinishableUnit).toBeDefined();
        const keys = [
          finishedUnitKey(first!.cacheKey, { outcome: "failed", runs: failedRuns }, shaA),
          ...(includeLegacy
            ? [finishedUnitKey(second!.cacheKey, { outcome: "failed", runs: failedRuns })]
            : []),
          finishedUnitKey(third!.cacheKey, { outcome: "passed", runs: third!.runs }, shaA),
          finishedUnitKey(
            unfinishableUnit!.cacheKey,
            { outcome: "unfinishable", runs: 0, runningMs: admissionUnitBudgetMs.tests },
            shaA,
          ),
        ];
        const groupA = { kind: "tests" as const, file: "a.test.ts", key: "k".repeat(64), units };
        const groupB = {
          kind: "tests" as const,
          file: "b.test.ts",
          key: "u".repeat(64),
          units: unfinishableUnits,
        };
        const sameCommit = finishedUnitsOf(keys, shaA);
        expect(sameCommit.get(first!.cacheKey)?.outcome).toBe("failed");
        expect(sameCommit.get(third!.cacheKey)?.outcome).toBe("passed");
        expect(sameCommit.get(unfinishableUnit!.cacheKey)?.outcome).toBe("unfinishable");
        expect(sameCommit.has(second!.cacheKey)).toBe(false);
        const onSame = scheduleAdmission([groupA, groupB], sameCommit, 100);
        expect(onSame.plans[0]!.state).toBe("failed");
        expect(onSame.plans[1]!.state).toBe("unfinishable");
        expect(onSame.units.now.length + onSame.units.later.length).toBe(0);

        const newerCommit = finishedUnitsOf(keys, shaB);
        expect(newerCommit.has(first!.cacheKey)).toBe(false);
        expect(newerCommit.has(second!.cacheKey)).toBe(false);
        expect(newerCommit.get(third!.cacheKey)?.outcome).toBe("passed");
        expect(newerCommit.get(unfinishableUnit!.cacheKey)?.outcome).toBe("unfinishable");
        const onNewer = scheduleAdmission([groupA, groupB], newerCommit, 100);
        expect(onNewer.plans[0]!.state).toBe("pending");
        expect(onNewer.plans[1]!.state).toBe("unfinishable");
        const scheduledKeys = [...onNewer.units.now, ...onNewer.units.later].map(
          (unit) => unit.cacheKey,
        );
        expect(scheduledKeys).toContain(first!.cacheKey);
        expect(scheduledKeys).toContain(second!.cacheKey);
        expect(scheduledKeys).not.toContain(third!.cacheKey);
        expect(scheduledKeys).not.toContain(unfinishableUnit!.cacheKey);

        const root = mkdtempSync(join(tmpdir(), "gate-failed-commit-"));
        try {
          const reportsA = join(root, "reports-a");
          const reportsB = join(root, "reports-b");
          const known = join(root, "known");
          mkdirSync(join(reportsA, "u0"), { recursive: true });
          mkdirSync(join(reportsA, "u1"), { recursive: true });
          mkdirSync(join(reportsB, "u0"), { recursive: true });
          mkdirSync(known, { recursive: true });
          if (includeLegacy)
            writeFileSync(
              join(known, finishedUnitsFile),
              JSON.stringify([
                finishedUnitKey(second!.cacheKey, { outcome: "failed", runs: failedRuns }),
              ]),
            );
          const journeyKey = "j".repeat(64);
          const buildFailedUnit = {
            kind: "journeys" as const,
            file: "journeys/test/demo.journey.ts",
            key: "b".repeat(64),
            cacheKey: `gate-adm-v2-journeys-${"b".repeat(40)}-c0-p0`,
            plannedRuns: 10,
            cell: 0,
            part: 0,
            outcome: "failed" as const,
            runs: 10,
            failedRuns: 10,
            durationMs: 5_000,
            commit: shaA,
            recordedAt: "2026-12-01T00:00:00.000Z",
            journeys: [
              { journey: "demo.web", key: journeyKey, runs: 0, failedRuns: 0, longestMs: 0 },
            ],
          };
          writeFileSync(
            join(reportsA, "u0", "admission-unit.json"),
            Schema.encodeSync(AdmissionUnitResultJson)({
              kind: "tests",
              file: first!.file,
              key: first!.key,
              cacheKey: first!.cacheKey,
              plannedRuns: first!.runs,
              cell: first!.cell,
              part: first!.part,
              outcome: "failed",
              runs: failedRuns,
              failedRuns: 1,
              durationMs: 1_000,
              commit: shaA,
              recordedAt: "2026-12-01T00:00:00.000Z",
            }),
          );
          writeFileSync(
            join(reportsA, "u1", "admission-unit.json"),
            Schema.encodeSync(AdmissionUnitResultJson)(buildFailedUnit),
          );
          yield* recordBacklogUnits(reportsA, known, undefined, shaA);
          const buildJourneyKey = journeyRecordKey({
            journeyKey,
            cell: 0,
            unitKey: buildFailedUnit.key,
            part: 0,
            members: 1,
          });
          expect(readFinishedUnits(known, shaA).get(first!.cacheKey)?.outcome).toBe("failed");
          expect(readFinishedUnits(known, shaA).get(buildJourneyKey)?.outcome).toBe("failed");
          expect(readFinishedUnits(known, shaB).has(first!.cacheKey)).toBe(false);
          expect(readFinishedUnits(known, shaB).has(buildJourneyKey)).toBe(false);
          const buildVerdict = admissionResults(
            {
              admission: [
                {
                  kind: "journeys",
                  file: "journeys/test/demo.journey.ts",
                  journey: "demo.web",
                  key: journeyKey,
                  units: 6,
                  done: 0,
                  passes: { earned: 0, required: 60 },
                  owed: [{ cell: 0, passes: 10 }],
                  failed: [],
                  unfinishable: [],
                  state: "pending",
                },
              ],
              admissionUnits: { now: [], later: [], deferred: 0 },
            } as unknown as GatePlan,
            [buildFailedUnit],
          );
          expect(buildVerdict[0]!.state).toBe("failed");

          writeFileSync(
            join(reportsB, "u0", "admission-unit.json"),
            Schema.encodeSync(AdmissionUnitResultJson)({
              kind: "tests",
              file: third!.file,
              key: third!.key,
              cacheKey: third!.cacheKey,
              plannedRuns: third!.runs,
              cell: third!.cell,
              part: third!.part,
              outcome: "passed",
              runs: third!.runs,
              failedRuns: 0,
              durationMs: 1_000,
              commit: shaB,
              recordedAt: "2026-12-01T00:01:00.000Z",
            }),
          );
          mkdirSync(join(reportsB, "u1"), { recursive: true });
          writeFileSync(
            join(reportsB, "u1", "admission-unit.json"),
            Schema.encodeSync(AdmissionUnitResultJson)({
              kind: "tests",
              file: first!.file,
              key: first!.key,
              cacheKey: first!.cacheKey,
              plannedRuns: first!.runs,
              cell: first!.cell,
              part: first!.part,
              outcome: "failed",
              runs: failedRuns,
              failedRuns: 1,
              durationMs: 1_000,
              commit: shaA,
              recordedAt: "2026-12-01T00:00:30.000Z",
            }),
          );
          yield* recordBacklogUnits(reportsB, known, undefined, shaB);
          const persisted = JSON.parse(
            readFileSync(join(known, finishedUnitsFile), "utf8"),
          ) as ReadonlyArray<string>;
          expect(persisted.some((entry) => entry.includes("--failed--"))).toBe(false);
          expect(readFinishedUnits(known, shaB).get(third!.cacheKey)?.outcome).toBe("passed");
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 10 },
  ),
  "recordings-do-not-readmit-journeys": property(
    {
      beforeAria: Schema.String.check(Schema.isPattern(/^[a-z0-9 ]{1,24}$/u)),
      afterAria: Schema.String.check(Schema.isPattern(/^[a-z0-9 ]{1,24}$/u)),
      editMark: Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,12}$/u)),
    },
    ({ beforeAria, afterAria, editMark }) =>
      Effect.sync(() => {
        const root = mkdtempSync(join(tmpdir(), "gate-recordings-"));
        try {
          const git = (args: ReadonlyArray<string>) =>
            execFileSync("git", [...args], {
              cwd: root,
              encoding: "utf8",
              env: {
                ...process.env,
                GIT_AUTHOR_NAME: "Test",
                GIT_AUTHOR_EMAIL: "test@example.com",
                GIT_COMMITTER_NAME: "Test",
                GIT_COMMITTER_EMAIL: "test@example.com",
              },
            }).trim();
          git(["init", "-q"]);
          const write = (rel: string, content: string) => {
            const full = join(root, rel);
            mkdirSync(join(full, ".."), { recursive: true });
            writeFileSync(full, content);
          };
          const commit = (message: string) => {
            git(["add", "-A"]);
            git(["commit", "-q", "-m", message]);
            return git(["rev-parse", "HEAD^{tree}"]);
          };
          const file = "journeys/test/demo.journey.ts";
          const journeyId = "demo.web";
          const journeySource = (tag: string) =>
            [
              `import { journey } from "../src/implementation/harness.ts";`,
              `import { web } from "../src/journeys/demo.ts";`,
              `journey(web, () => "${tag}");`,
              "",
            ].join("\n");
          write("journeys/src/journeys/demo.ts", `export const web = { id: "${journeyId}" };\n`);
          write(file, journeySource("base"));
          write(
            `journeys/test/__journeys__/${journeyId}/listed.aria.yml`,
            `- text: ${beforeAria}\n`,
          );
          const baseTree = commit("base");

          write(
            `journeys/test/__journeys__/${journeyId}/listed.aria.yml`,
            `- text: ${afterAria}-updated\n`,
          );
          write(`journeys/test/__journeys__/${journeyId}/extra.aria.yml`, `- text: ${editMark}\n`);
          const rerecordedTree = commit("rerecord");

          write(file, journeySource(`edited-${editMark}`));
          const editedTree = commit("edit-journey");

          const journeysNamed = (module: string, exported: string) =>
            module === "journeys/src/journeys/demo.ts" && exported === "web"
              ? [journeyId]
              : undefined;
          const baseKey = journeySliceKeys({
            root,
            tree: baseTree,
            files: [file],
            side: "head",
            journeysNamed,
          }).get(journeyId);
          const rerecordedKey = journeySliceKeys({
            root,
            tree: rerecordedTree,
            files: [file],
            side: "head",
            journeysNamed,
          }).get(journeyId);
          const editedKey = journeySliceKeys({
            root,
            tree: editedTree,
            files: [file],
            side: "head",
            journeysNamed,
          }).get(journeyId);

          expect(baseKey).toBeDefined();
          expect(rerecordedKey).toBe(baseKey);
          expect(editedKey).not.toBe(baseKey);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    { runs: 6 },
  ),
  "harness-lockfile-ignores-product-deps": property(
    {
      kind: Schema.Literals(["tests", "hosted", "journeys"]),
      appsVersion: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      effectPatch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      playwrightPatch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      vitestPatch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      trustedPostgres: Schema.Boolean,
    },
    ({ kind, appsVersion, effectPatch, playwrightPatch, vitestPatch, trustedPostgres }) =>
      Effect.sync(() => {
        const makeLock = (options: {
          readonly appsVer: number;
          readonly effectVer: string;
          readonly vitestVer: string;
          readonly chaiVer: string;
          readonly viteVer: string;
          readonly rolldownVer: string;
          readonly jsdomVer: string;
          readonly playwrightVer: string;
          readonly pgVer: string;
          readonly trustedPg: boolean;
          readonly trustedWorkerd: boolean;
          readonly bom?: boolean;
        }) =>
          `${options.bom === true ? "\uFEFF" : ""}{\r// cr-only comment\r
          "lockfileVersion": 1,
          "workspaces": {
            "packages/apps": { "name": "apps", "version": "0.0.1-beta.${options.appsVer}", },
          },
          "trustedDependencies": [
            ${options.trustedPg ? '"@embedded-postgres/linux-x64",' : ""}
            ${options.trustedWorkerd ? '"workerd",' : ""}
          ],
          "patchedDependencies": {
            "effect@${options.effectVer}": "patches/effect@${options.effectVer}.patch",
            "playwright-core@${options.playwrightVer}": "patches/playwright-core@${options.playwrightVer}.patch",
          },
          "packages": {
            "effect": ["effect@${options.effectVer}", "", {}, "sha512-eff-${options.effectVer}"],
            "jsdom": ["jsdom@${options.jsdomVer}", "", {}, "sha512-jsdom-${options.jsdomVer}"],
            "vitest": ["vitest@${options.vitestVer}", "", { "dependencies": { "chai": "^6.0.0" }, "peerDependencies": { "vite": "^7.0.0", "jsdom": "*" }, "optionalPeers": ["jsdom"] }, "sha512-vit-${options.vitestVer}"],
            "vitest/vite": ["vite@${options.viteVer}", "", { "dependencies": { "rolldown": "^1.0.0" } }, "sha512-vite-${options.viteVer}"],
            "vitest/vite/rolldown": ["rolldown@${options.rolldownVer}", "", {}, "sha512-rd-${options.rolldownVer}"],
            "chai": ["chai@${options.chaiVer}", "", {}, "sha512-chai-${options.chaiVer}"],
            "@effect/vitest": ["@effect/vitest@4.1.4", "", { "peerDependencies": { "effect": "^4.1.4" } }, "sha512-ev"],
            "@executor-js/emulate": ["@executor-js/emulate@0.16.0", "", {}, "sha512-emu"],
            "@embedded-postgres/linux-x64": ["@embedded-postgres/linux-x64@${options.pgVer}", "", {}, "sha512-pg-${options.pgVer}"],
            "playwright": ["playwright@${options.playwrightVer}", "", { "dependencies": { "playwright-core": "${options.playwrightVer}" } }, "sha512-pw-${options.playwrightVer}"],
            "playwright-core": ["playwright-core@${options.playwrightVer}", "", {}, "sha512-pwc-${options.playwrightVer}"],
          },
        }`;
        const baseOpts = {
          appsVer: appsVersion,
          effectVer: "4.1.4",
          vitestVer: "5.0.1",
          chaiVer: "6.2.2",
          viteVer: "7.3.0",
          rolldownVer: "1.0.0",
          jsdomVer: "26.0.0",
          playwrightVer: "1.63.0",
          pgVer: "17.12.0",
          trustedPg: trustedPostgres,
          trustedWorkerd: true,
        };
        const basePatches = new Map<string, string>([
          ["patches/effect@4.1.4.patch", `eff-${effectPatch}`],
          ["patches/playwright-core@1.63.0.patch", `pw-${playwrightPatch}`],
        ]);
        const baseDigest = harnessLockfileDigest({
          lockfile: makeLock(baseOpts),
          kind,
          patchHashes: basePatches,
        });
        expect(
          harnessLockfileDigest({
            lockfile: makeLock({ ...baseOpts, bom: true }),
            kind,
            patchHashes: basePatches,
          }),
        ).toBe(baseDigest);

        const productChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({
            ...baseOpts,
            appsVer: appsVersion + 1,
            effectVer: "4.1.5",
            jsdomVer: "26.0.1",
            trustedWorkerd: false,
          }),
          kind,
          patchHashes: new Map<string, string>([
            ["patches/effect@4.1.5.patch", `eff-${effectPatch + 1}`],
            ["patches/playwright-core@1.63.0.patch", `pw-${playwrightPatch}`],
          ]),
        });
        expect(productChangedDigest).toBe(baseDigest);

        const vitestChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, vitestVer: `5.0.${vitestPatch + 2}` }),
          kind,
          patchHashes: basePatches,
        });
        expect(vitestChangedDigest).not.toBe(baseDigest);

        const chaiChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, chaiVer: `6.2.${vitestPatch + 3}` }),
          kind,
          patchHashes: basePatches,
        });
        expect(chaiChangedDigest).not.toBe(baseDigest);

        const viteChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, viteVer: `7.3.${vitestPatch + 1}` }),
          kind,
          patchHashes: basePatches,
        });
        expect(viteChangedDigest).not.toBe(baseDigest);

        const rolldownChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, rolldownVer: `1.0.${vitestPatch + 1}` }),
          kind,
          patchHashes: basePatches,
        });
        expect(rolldownChangedDigest).not.toBe(baseDigest);

        const pwPatchChangedDigest = harnessLockfileDigest({
          lockfile: makeLock(baseOpts),
          kind,
          patchHashes: new Map<string, string>([
            ["patches/effect@4.1.4.patch", `eff-${effectPatch}`],
            ["patches/playwright-core@1.63.0.patch", `pw-${playwrightPatch + 1}`],
          ]),
        });
        if (kind === "journeys") expect(pwPatchChangedDigest).not.toBe(baseDigest);
        else expect(pwPatchChangedDigest).toBe(baseDigest);

        const trustedPgChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, trustedPg: !trustedPostgres }),
          kind,
          patchHashes: basePatches,
        });
        if (kind === "tests") expect(trustedPgChangedDigest).toBe(baseDigest);
        else expect(trustedPgChangedDigest).not.toBe(baseDigest);

        const baseManifest = rootManifestDigest(
          JSON.stringify({
            workspaces: ["packages/*"],
            type: "module",
            scripts: { "apps:build": "echo a", "journeys:build": "echo j" },
            devDependencies: { effect: "4.1.4" },
            patchedDependencies: { "effect@4.1.4": "patches/effect@4.1.4.patch" },
            overrides: { effect: "4.1.4" },
            trustedDependencies: ["workerd"],
          }),
          kind,
        );
        const productManifest = rootManifestDigest(
          JSON.stringify({
            workspaces: ["packages/*"],
            type: "module",
            scripts: { "apps:build": "echo a", "journeys:build": "echo j" },
            devDependencies: { effect: "4.1.5", alchemy: "2.0.0" },
            patchedDependencies: { "effect@4.1.5": "patches/effect@4.1.5.patch" },
            overrides: { effect: "4.1.5" },
            trustedDependencies: ["workerd", "electron"],
          }),
          kind,
        );
        expect(productManifest).toBe(baseManifest);

        expect(admissionInputs[kind]).not.toContain("bun.lock");
        expect(admissionInputs[kind]).not.toContain("patches");
        expect(journeyHarnessPaths).toContain("bun.lock");
        expect(journeyHarnessPaths).toContain("patches/");
        expect(hostedHarnessPaths).toContain("bun.lock");
        expect(hostedHarnessPaths).toContain("patches/");

        expect(() =>
          harnessLockfileDigest({
            lockfile: '{"packages":{,}}',
            kind,
            patchHashes: basePatches,
          }),
        ).toThrow();
        expect(() =>
          harnessLockfileDigest({
            lockfile: '{"packages":{"vitest":false}}',
            kind,
            patchHashes: basePatches,
          }),
        ).toThrow();
      }),
  ),
});

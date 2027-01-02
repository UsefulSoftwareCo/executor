import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  attemptClock,
  attemptClockVariable,
  handedClockOf,
} from "../src/implementation/gate/attempt-clock.ts";
import type { Journey } from "../../journeys/src/contracts/journey.ts";
import {
  StepId,
  type JourneySideRun,
  type KnownResult,
  type StepResult,
  type Timeline,
  type TestSummary,
} from "../src/contracts/gate.ts";
import {
  appsNextTestPaths,
  journeyHarnessPaths,
  desktopProductRoots,
  hostedHarnessPaths,
  hostedProductRoots,
  isProductCode,
  journeyFileOf,
  journeyMachinePaths,
  journeyProductRoots,
  workEndsByMs,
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
  harnessLockfileDigest,
  journeyHarnessInputs,
  planAppsNext,
  planHosted,
  planJourneys,
  rootManifestDigest,
  shardJourneys,
  shardLimits,
  plannedMachineMs,
  resolveCommitsIn,
  type History,
} from "../src/implementation/gate/plan.ts";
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
import {
  appsNextRoot,
  filesLoadedBy,
  isInRepository,
  outsideFilesOf,
  repositoryRoot,
} from "../testing/apps-next-files.ts";
import { readWorkspaceGraph } from "../src/implementation/gate/workspaces.ts";
import { stepsOfGroup } from "../src/implementation/gate/steps.ts";
import { pairExpectationOf } from "../src/implementation/gate/journey-evidence.ts";
import { flakeEventOf } from "../src/implementation/gate/watch.ts";
import { inputsNoteOf, lateCause } from "../src/implementation/gate/report.ts";
import declarations from "./gate-plan.verifies.ts";

const isRunByAJourney = (path: string) => path.endsWith(".journey.ts") || isProductCode(path);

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

const desktop = {
  id: "desktop-local.rotate-key",
  feature: "local.rotate-api-key",
  surface: "desktop",
  title: "Rotate the key in the desktop app",
  instance: "desktop",
  proves: ["local.rotate-api-key/desktop-rotates"],
  checkpoints: [
    { id: "rotated", behavior: "local.rotate-api-key/desktop-rotates", caption: "Rotated" },
  ],
} as const satisfies Journey;

const paths = {
  docs: "apps/docs/content/intro.mdx",
  desktopCode: "apps/local/desktop/src/implementation/rotation.ts",
  desktopTest: "apps/local/desktop/test/mac-launcher.test.ts",
  desktopSupport: "journeys/test/support/desktop.ts",
  sharedSupport: "journeys/test/support/notebook.ts",
  launcher: "apps/cli/launcher/npm-launcher.mjs",
  framework: "packages/apps-next/src/entry.ts",
  frameworkTest: "packages/apps-next/test/entry.test.ts",
  machineScript: "ci/scripts/desktop-machine.ts",
  network: "scripts/no-network/netns.sh",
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
  "a-re-run-keeps-its-clock": property(
    {
      attempt: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      delaySeconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 * 3600 })),
      planSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 40 })),
      journeySeconds: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 40 })),
      ).check(Schema.isBetweenLength(1, 40)),
    },
    ({ attempt, delaySeconds, planSeconds, journeySeconds }) =>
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
        const firstRun = shardJourneys(items, {}, shardLimits, sincePlan);
        const thisRun = shardJourneys(
          items,
          {},
          shardLimits,
          attemptStartedAt + planSeconds * 1000 - Date.parse(clock.startedAt),
        );
        expect(thisRun).toEqual(firstRun);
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
          desktopDirectories: ["apps/local/desktop", "packages/ui"],
          contract: { features: new Map(), unattributed: [] },
          journeys: [web, skills, desktop],
        });
        const has = (name: PathName, status?: string) =>
          changed.some(
            (change) => change.path === name && (status === undefined || change.status === status),
          );
        const all =
          has("product") ||
          has("sharedSupport") ||
          has("desktopSupport") ||
          has("launcher") ||
          has("framework") ||
          has("machineScript") ||
          has("network");
        const webPlanned = all || has("listed") || has("narrowed");
        const skillsPlanned = all || has("skillsBody");
        const desktopPlanned = all || has("desktopCode");
        expect(plan.planned.map((journey) => journey.id).toSorted()).toEqual([
          ...(webPlanned ? ["browse-apps.web"] : []),
          ...(desktopPlanned ? ["desktop-local.rotate-key"] : []),
          ...(skillsPlanned ? ["read-skills.mcp"] : []),
        ]);
        const planned = plan.planned.find((journey) => journey.id === "browse-apps.web");
        if (planned !== undefined)
          expect(planned.expectedChanged).toEqual(
            (["listed", "narrowed"] as const).filter((name) => has(name, "M")),
          );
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
          (path) => path.startsWith("lab/") || path.startsWith("journeys/src/implementation/"),
        );
        expect(plan.shared.length > 0).toBe(machinery);
        expect(
          journeyHarnessInputs.some((input) =>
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
  "apps-2-tests-run-for-what-they-load": property(
    {
      changed: Schema.Array(
        Schema.Struct({
          path: Schema.Literals([
            "packages/apps-next/src/Webhooks.ts",
            "packages/apps-next/test-apps/pull-requests/test/repeats.test.ts",
            "packages/apps-next/bun.lock",
            "packages/apps/src/implementation/openapi.ts",
            "packages/apps-host/src/worker/preview-build.ts",
            "packages/apps-host/scripts/preview-verify.ts",
            "bun.lock",
            "packages/apps-host/test/host-fetch.test.ts",
            "packages/apps-next-notes.md",
            "packages/apps/package.json",
            "packages/sdk/src/core.ts",
            "apps/hosted/cloud/src/server.ts",
          ]),
        }),
      ).check(Schema.isBetweenLength(0, 5)),
    },
    ({ changed }) =>
      Effect.sync(() => {
        const paths = [...new Set(changed.map(({ path }) => path))];
        const unrelated = new Set<string>([
          "packages/apps-host/test/host-fetch.test.ts",
          "packages/apps-next-notes.md",
          "packages/apps/package.json",
          "packages/sdk/src/core.ts",
          "apps/hosted/cloud/src/server.ts",
        ]);
        const plan = planAppsNext(paths);
        expect(plan.planned).toBe(paths.some((path) => !unrelated.has(path)));
        expect(plan.because.length > 0).toBe(plan.planned);
        const step = stepsOfGroup("apps-next").find(({ id }) => id === "apps-next-tests");
        expect(step?.fineInputs).toEqual({ kind: "paths", paths: [...appsNextTestPaths] });
        expect(
          outsideFilesOf(appsNextRoot).filter((file) => !planAppsNext([file]).planned),
        ).toEqual([]);
      }),
    { runs: 10 },
  ),
  "nothing-a-journey-loads-is-unplanned": property(
    {},
    () =>
      Effect.sync(() => {
        const graph = readWorkspaceGraph(repositoryRoot);
        const roots = {
          productDirectories: graph.closure([...journeyProductRoots]),
          hostedDirectories: graph.closure([...hostedProductRoots]),
          desktopDirectories: graph.closure([...desktopProductRoots]),
        };
        const plansFor = (path: string) =>
          planJourneys({
            kind: "pull-request",
            changes: [{ status: "M", path }],
            ...roots,
            contract: { features: new Map(), unattributed: [] },
            journeys: declaredJourneys,
          }).planned.map((journey) => journey.id);
        const notRunByAJourney = new Set(["policy", "journeys", "lab"]);
        const products = [
          ...new Set([
            ...roots.productDirectories,
            ...roots.hostedDirectories,
            ...roots.desktopDirectories,
          ]),
        ].filter((directory) => !notRunByAJourney.has(directory));
        const loaded = filesLoadedBy(
          [
            ...products.map((directory) => `${directory}/src`).filter(isInRepository),
            "lab/src",
            "journeys/src/implementation",
            "scripts/journeys.ts",
            "scripts/images.ts",
            "scripts/reuse.ts",
            ...journeyMachinePaths.filter((path) => path.startsWith("ci/scripts/")),
            ...new Set(declaredJourneys.map((journey) => journeyFileOf(journey.id))),
          ],
          isRunByAJourney,
        );
        for (const reached of ["packages/apps-next/src/", "apps/docs/", "journeys/test/support/"])
          expect(
            loaded.some((file) => file.startsWith(reached)),
            `the imports lead to ${reached}`,
          ).toBe(true);
        expect(loaded.filter((file) => plansFor(file).length === 0)).toEqual([]);
        const plansHosted = (path: string) =>
          planHosted({
            kind: "pull-request",
            paths: [path],
            productDirectories: roots.hostedDirectories,
          }).planned;
        const loadedByHosted = filesLoadedBy(
          [
            ...roots.hostedDirectories
              .filter((directory) => !notRunByAJourney.has(directory))
              .map((directory) => `${directory}/src`)
              .filter(isInRepository),
            "scripts/test.ts",
            "scripts/images.ts",
            "scripts/reuse.ts",
          ],
          isProductCode,
        );
        expect(loadedByHosted).toEqual(
          expect.arrayContaining(["packages/apps-next/src/entry.ts", "scripts/images.ts"]),
        );
        expect([...loadedByHosted, "ci/src/cli.ts"].filter((file) => !plansHosted(file))).toEqual(
          [],
        );
      }),
    { runs: 1 },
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
  "machines-finish-by-the-verdicts-clock": property(
    {
      journeys: Schema.Array(
        Schema.Struct({
          pool: Schema.Literals(["local", "cloud", "self-host"]),
          file: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
          seconds: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 60 })),
        }),
      ).check(Schema.isBetweenLength(1, 60)),
      costs: Schema.Array(
        Schema.Struct({
          startSeconds: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 60 })),
          setupSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 25 })),
          fixedSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 110 })),
        }),
      ).check(Schema.isBetweenLength(3, 3)),
    },
    ({ journeys, costs }) =>
      Effect.sync(() => {
        const pools = ["local", "cloud", "self-host"] as const;
        const pushedAt = Date.parse("2026-11-26T20:41:35Z");
        const iso = (ms: number) => new Date(ms).toISOString();
        const items = journeys.map((journey, index) => ({
          journey: `j${index}`,
          file: `journeys/test/f${journey.file}.journey.ts`,
          pool: journey.pool,
          estimatedMs: journey.seconds * 1000,
        }));
        const chosen = (pool: (typeof pools)[number]) => costs[pools.indexOf(pool)]!;
        const runs: Array<JourneySideRun> = [];
        const jobs: Array<Timeline["jobs"][number]> = [];
        pools.forEach((pool, poolIndex) => {
          const mine = items.filter((item) => item.pool === pool);
          if (mine.length === 0) return;
          const cost = chosen(pool);
          const chains = new Map<string, number>();
          for (const item of mine)
            chains.set(item.file, (chains.get(item.file) ?? 0) + item.estimatedMs);
          const workers = pool === "cloud" ? 2 : 4;
          const wallMs = Math.max(
            mine.reduce((sum, item) => sum + item.estimatedMs, 0) / workers,
            ...chains.values(),
          );
          const started = pushedAt + cost.startSeconds * 1000;
          const stepStarted = started + cost.setupSeconds * 1000;
          const stepEnded = stepStarted + cost.fixedSeconds * 1000 + wallMs;
          jobs.push({
            name: `journeys after ${poolIndex} ${pool}`,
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
            side: "after",
            shard: poolIndex,
            commit: "a".repeat(40),
            files: [],
            isolation: "loopback-only namespace",
            buildMs: 0,
            runMs: 0,
            replay: "",
            outcomes: mine.map((item) => ({
              journey: item.journey,
              file: item.file,
              status: "passed" as const,
              durationMs: item.estimatedMs,
              checkpoints: [],
            })),
          });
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
        for (const pool of pools) {
          if (!items.some((item) => item.pool === pool)) continue;
          const cost = chosen(pool);
          const got = measured[pool]!.after!;
          expect(got.startMs).toBe(cost.startSeconds * 1000);
          expect(got.setupMs).toBe(cost.setupSeconds * 1000);
          expect(Math.abs(got.fixedMs - cost.fixedSeconds * 1000)).toBeLessThanOrEqual(1);
        }
        const shards = shardJourneys(items, measured);
        expect(shards.flatMap((shard) => shard.journeys).toSorted()).toEqual(
          items.map((item) => item.journey).toSorted(),
        );
        for (const pool of pools) {
          const mine = shards.filter((shard) => (shard.pool ?? "local") === pool);
          const count = items.filter((item) => item.pool === pool).length;
          if (mine.length === Math.min(16, count)) continue;
          for (const shard of mine) {
            const members = items.filter((item) => shard.journeys.includes(item.journey));
            expect(
              measured[pool]!.after!.startMs + plannedMachineMs(members, pool, measured),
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
        const shards = shardJourneys(items, costs, shardLimits, plannedAtMs);
        if (shards.length < Math.min(shardLimits.maxShards, items.length))
          for (const shard of shards) {
            const members = items.filter((item) => shard.journeys.includes(item.journey));
            expect(
              plannedAtMs + cost.pickupMs! + plannedMachineMs(members, "local", costs),
            ).toBeLessThanOrEqual(workEndsByMs + 1);
          }
        const later = shardJourneys(items, costs, shardLimits, plannedAtMs + 15_000);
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
        const shards = shardJourneys(items, unseen, shardLimits, plannedAtMs);
        const fresh = shardJourneys(items, machineCostsOf(history), shardLimits, plannedAtMs);
        expect(shards.length).toBeGreaterThanOrEqual(fresh.length);
        if (shards.length >= Math.min(shardLimits.maxShards, items.length)) return;
        const cost = unseen.local!.after!;
        for (const shard of shards) {
          const members = items.filter((item) => shard.journeys.includes(item.journey));
          const wall = plannedMachineMs(members, "local", unseen) - cost.setupMs - cost.fixedMs;
          expect(
            plannedAtMs +
              cost.pickupMs! +
              cost.setupMs +
              (cost.fixedMs + wall) * (1 + staleCostMargin),
          ).toBeLessThanOrEqual(workEndsByMs + 1);
        }
      }),
  ),
  "harness-lockfile-ignores-product-deps": property(
    {
      appsVersion: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      effectPatch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      playwrightPatch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      vitestPatch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
      trustedPostgres: Schema.Boolean,
    },
    ({ appsVersion, effectPatch, playwrightPatch, vitestPatch, trustedPostgres }) =>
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
          patchHashes: basePatches,
        });
        expect(
          harnessLockfileDigest({
            lockfile: makeLock({ ...baseOpts, bom: true }),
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
          patchHashes: new Map<string, string>([
            ["patches/effect@4.1.5.patch", `eff-${effectPatch + 1}`],
            ["patches/playwright-core@1.63.0.patch", `pw-${playwrightPatch}`],
          ]),
        });
        expect(productChangedDigest).toBe(baseDigest);

        const vitestChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, vitestVer: `5.0.${vitestPatch + 2}` }),
          patchHashes: basePatches,
        });
        expect(vitestChangedDigest).not.toBe(baseDigest);

        const chaiChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, chaiVer: `6.2.${vitestPatch + 3}` }),
          patchHashes: basePatches,
        });
        expect(chaiChangedDigest).not.toBe(baseDigest);

        const viteChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, viteVer: `7.3.${vitestPatch + 1}` }),
          patchHashes: basePatches,
        });
        expect(viteChangedDigest).not.toBe(baseDigest);

        const rolldownChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, rolldownVer: `1.0.${vitestPatch + 1}` }),
          patchHashes: basePatches,
        });
        expect(rolldownChangedDigest).not.toBe(baseDigest);

        const pwPatchChangedDigest = harnessLockfileDigest({
          lockfile: makeLock(baseOpts),
          patchHashes: new Map<string, string>([
            ["patches/effect@4.1.4.patch", `eff-${effectPatch}`],
            ["patches/playwright-core@1.63.0.patch", `pw-${playwrightPatch + 1}`],
          ]),
        });
        expect(pwPatchChangedDigest).not.toBe(baseDigest);

        const trustedPgChangedDigest = harnessLockfileDigest({
          lockfile: makeLock({ ...baseOpts, trustedPg: !trustedPostgres }),
          patchHashes: basePatches,
        });
        expect(trustedPgChangedDigest).not.toBe(baseDigest);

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
        );
        expect(productManifest).toBe(baseManifest);

        expect(journeyHarnessInputs).not.toContain("bun.lock");
        expect(journeyHarnessInputs).not.toContain("patches");
        expect(journeyHarnessPaths).toContain("bun.lock");
        expect(journeyHarnessPaths).toContain("patches/");
        expect(hostedHarnessPaths).toContain("bun.lock");
        expect(hostedHarnessPaths).toContain("patches/");

        expect(() =>
          harnessLockfileDigest({
            lockfile: '{"packages":{,}}',
            patchHashes: basePatches,
          }),
        ).toThrow();
        expect(() =>
          harnessLockfileDigest({
            lockfile: '{"packages":{"vitest":false}}',
            patchHashes: basePatches,
          }),
        ).toThrow();
      }),
  ),
});

import { matchesGlob } from "node:path";
export {
  admissionRunsPerFile,
  admissionUnitsLater,
  admissionUnitsNow,
  harnessCheckRuns,
  reearnUnitsDefault,
} from "./admission-schedule.ts";
export const proofCodePaths = [
  ".github/",
  "ci/",
  "lab/",
  "journeys/",
  "scripts/test.ts",
  "scripts/test-admission.ts",
  "scripts/journeys.ts",
  "scripts/check.ts",
  "scripts/typecheck.ts",
  "scripts/oxlint-plugin.ts",
  "vitest.config.ts",
  "vitest.journeys.config.ts",
  ".oxlintrc.jsonc",
  ".oxfmtrc.json",
  "package.json",
  "bunfig.toml",
] as const;

export const notProofCode = ["journeys/test/__journeys__/"] as const;

export const isProofCode = (file: string) =>
  matchesPath(proofCodePaths, file) && !matchesPath(notProofCode, file);

export const testFilePattern = /(^|\/)test\/.*\.test\.ts$/u;

export const authorTestExclude = [
  "packages/apps-next/example/**",
  "packages/apps-next/template/**",
  "packages/apps-next/skills/app-authoring/samples/**",
  "packages/apps-next/test-apps/**",
];

export const isSuiteTestFile = (path: string) =>
  testFilePattern.test(path) && !authorTestExclude.some((pattern) => matchesGlob(path, pattern));

export const isProductCode = (path: string) =>
  !/(^|\/)(test|tests|__tests__)\//u.test(path) && !/\.(test|spec)\.tsx?$/u.test(path);

export const journeyFilePattern = /^journeys\/test\/([a-z0-9][a-z0-9-]*)\.journey\.ts$/u;

export const journeyHarnessPaths = [
  "lab/",
  "journeys/src/implementation/",
  "journeys/src/contracts/",
  "journeys/scripts/base.ts",
  "journeys/package.json",
  "scripts/journeys.ts",
  "vitest.journeys.config.ts",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  "patches/",
  "ci/src/contracts/gate-paths.ts",
  "ci/src/implementation/gate/plan.ts",
  "ci/src/implementation/gate/journeys.ts",
  "ci/src/implementation/gate/journey-evidence.ts",
] as const;

export const harnessPackages = {
  tests: ["vitest", "@effect/vitest", "@effect/platform-node", "@executor-js/emulate"],
  hosted: [
    "vitest",
    "@effect/vitest",
    "@effect/platform-node",
    "@executor-js/emulate",
    "@embedded-postgres/darwin-arm64",
    "@embedded-postgres/linux-arm64",
    "@embedded-postgres/linux-x64",
  ],
  journeys: [
    "vitest",
    "@effect/vitest",
    "@effect/platform-node",
    "@executor-js/emulate",
    "@embedded-postgres/darwin-arm64",
    "@embedded-postgres/linux-arm64",
    "@embedded-postgres/linux-x64",
    "playwright",
    "playwright-core",
  ],
} as const;

export const harnessExcludedPeers: ReadonlySet<string> = new Set(["effect"]);

export const hostedProductRoots = [
  "apps/hosted/server",
  "apps/hosted/cloud",
  "apps/hosted/self-host",
  "apps/hosted/web",
] as const;

export const hostedHarnessPaths = [
  "lab/",
  "vitest.config.ts",
  "vitest.hosted.config.ts",
  "scripts/test.ts",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  "patches/",
  "ci/src/implementation/gate/steps.ts",
] as const;

export const journeyProductRoots = [
  "apps/local/server",
  "apps/local/web",
  "packages/telemetry/viewer",
] as const;

export const matchesPath = (paths: ReadonlyArray<string>, file: string) =>
  paths.some((prefix) => (prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix));

export const journeyFileOf = (journeyId: string) =>
  `journeys/test/${journeyId.split(".")[0]}.journey.ts`;

export const journeyDeclarationOf = (journeyId: string) =>
  `journeys/src/journeys/${journeyId.split(".")[0]}.ts`;

export const journeyRecordingsOf = (journeyId: string) =>
  `journeys/test/__journeys__/${journeyId}/`;

export const journeyBaseOverlays = [
  {
    commit: "3bfadd78b0044a20c7520d16414d0294404812d2",
    landedIn: "ecd657b1154ab529fdfc0a10c4349ef88ee89125",
  },
  {
    commit: "ff48064afe3f841a9461ebbbc9e84cf4ee34d5d2",
    landedIn: "ecd657b1154ab529fdfc0a10c4349ef88ee89125",
  },
] as const;

export type BaseOverlay = { readonly commit: string; readonly landedIn: string };

export const baseOverlaysFor = (input: {
  readonly overlays: ReadonlyArray<BaseOverlay>;
  readonly journeysPlanned: boolean;
  readonly baseHas: (commit: string) => boolean;
}): ReadonlyArray<string> =>
  input.journeysPlanned
    ? input.overlays
        .filter((overlay) => !input.baseHas(overlay.landedIn))
        .map((overlay) => overlay.commit)
    : [];

export const journeyPools = {
  local: { setupMs: 15_000, perJourneyMs: 0, workers: 4, runMs: 60_000 },
  cloud: { setupMs: 135_000, perJourneyMs: 0, workers: 2, runMs: 65_000 },
  "self-host": { setupMs: 90_000, perJourneyMs: 0, workers: 4, runMs: 60_000 },
  desktop: { setupMs: 90_000, perJourneyMs: 0, workers: 2, runMs: 60_000 },
} as const;
export type JourneyPool = keyof typeof journeyPools;
export const journeyPoolOf = (journey: {
  readonly surface: string;
  readonly instance: string | undefined;
}): JourneyPool =>
  journey.instance === "cloud"
    ? "cloud"
    : journey.instance === "self-host"
      ? "self-host"
      : journey.surface === "desktop"
        ? "desktop"
        : "local";
export const journeyWorkersPerShard = 4;
export const journeyShardTargetMs = 60_000;
export const journeyMaxShards = 16;
export const journeyEstimateMs = 25_000;

export const hostedSessionEstimateMs = 70_000;
export const hostedTestPattern = /(^|\/)test\/hosted\/.*\.test\.ts$/u;
export const admissionMachineCpus = 16;
export const admissionMachineMemoryMb = 64 * 1024;
export const admissionMemoryReserveMb = 8 * 1024;
export const verdictTargetMs = 300_000;
export const verdictPlannedMs = 240_000;
export const gateTailMs = 35_000;
export const workEndsByMs = verdictPlannedMs - gateTailMs;
export const awaitedUnitsEndByMs = workEndsByMs;
export const awaitedUnitsStartAtMs = 50_000;
export const admissionUnitSetupMs = { tests: 26_000, hosted: 110_000, journeys: 50_000 } as const;
const unitBudget = (kind: keyof typeof admissionUnitSetupMs) =>
  Math.floor((awaitedUnitsEndByMs - awaitedUnitsStartAtMs - admissionUnitSetupMs[kind]) / 10_000) *
  10_000;
export const backlogUnitBudgetMs = 240_000;
export const hostedJourneyPrepareMs = 90_000;
export const unmeasuredStartMs = { cloud: 120_000, "self-host": 60_000 } as const;
export const productStartRuns = 5;
export const cloudRunsAtOnce = 2;
export const awaitableKinds: ReadonlySet<string> = new Set(["tests", "journeys"]);
export const admissionUnitBudgetMs = {
  tests: unitBudget("tests"),
  hosted: backlogUnitBudgetMs,
  journeys: unitBudget("journeys"),
} as const;
export const admissionBudgetVariable = "GATE_ADMISSION_UNITS";
export const reearnBudgetVariable = "GATE_REEARN_UNITS";
export const admissionFileSeparator = ",";
export const admissionDefaultFileMs = { tests: 5_000, hosted: 20_000, journeys: 40_000 } as const;
export const admissionTestFileSetupMs = 2_900;

export const evidenceBudgetBytes = 150 * 1024 * 1024;

import { matchesGlob } from "node:path";
export const proofCodePaths = [
  ".github/",
  "ci/",
  "lab/",
  "journeys/",
  "scripts/test.ts",
  "scripts/journeys.ts",
  "scripts/check.ts",
  "scripts/typecheck.ts",
  "scripts/typecheck-projects.ts",
  "scripts/typecheck-report.ts",
  "scripts/reuse.ts",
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

export const suiteMachinePaths = [
  ".dockerignore",
  ".gitignore",
  "ci/src/cli.ts",
  "ci/src/commands/gate.ts",
  "ci/src/commands/install.ts",
  "ci/src/contracts/memory-plan.ts",
  "ci/src/contracts/gate.ts",
  "ci/src/implementation/gate/",
  "ci/src/implementation/pinned-fetch.ts",
  "ci/src/implementation/reuse/",
  "scripts/images.ts",
  "scripts/no-network.ts",
  "scripts/no-network/",
  "scripts/reuse.ts",
  "scripts/typecheck-projects.ts",
  "scripts/typecheck-report.ts",
] as const;

export const journeyMachinePaths = [...suiteMachinePaths, "ci/scripts/desktop-machine.ts"] as const;

export const productPathsOutsideWorkspaces = [
  "apps/cli/launcher/",
  "apps/cli/package.json",
  "apps/docs/overview.ts",
  "apps/docs/tsconfig.json",
  "packages/apps-next/bun.lock",
  "packages/apps-next/bunfig.toml",
  "packages/apps-next/package.json",
  "packages/apps-next/skills/app-authoring/samples/",
  "packages/apps-next/src/",
  "packages/apps-next/testing/",
  "packages/apps-next/tsconfig.json",
  "playground/demo-apps/live-inbox/",
  "scripts/releases/config.ts",
] as const;

export const journeyHarnessPackages = [
  "vitest",
  "@effect/vitest",
  "@effect/platform-node",
  "@executor-js/emulate",
  "@embedded-postgres/darwin-arm64",
  "@embedded-postgres/linux-arm64",
  "@embedded-postgres/linux-x64",
  "playwright",
  "playwright-core",
] as const;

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

export const appsNextTestPaths = [
  "packages/apps-next/",
  "packages/apps/src/",
  "packages/apps-host/src/",
  "packages/apps-host/scripts/",
  "packages/apps-host/package.json",
  "bun.lock",
  "patches/",
  "ci/src/implementation/gate/steps.ts",
] as const;

export const journeyProductRoots = [
  "apps/local/server",
  "apps/local/web",
  "packages/telemetry/viewer",
] as const;

export const desktopProductRoots = ["apps/local/desktop"] as const;

export const journeySupportRoot = "journeys/test/support/";

export const matchesPath = (paths: ReadonlyArray<string>, file: string) =>
  paths.some((prefix) => (prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix));

export const journeyFileOf = (journeyId: string) =>
  `journeys/test/${journeyId.split(".")[0]}.journey.ts`;

export const journeyDeclarationOf = (journeyId: string) =>
  `journeys/src/journeys/${journeyId.split(".")[0]}.ts`;

export const journeyRecordingsOf = (journeyId: string) =>
  `journeys/test/__journeys__/${journeyId}/`;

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

export const hostedTestPattern = /(^|\/)test\/hosted\/.*\.test\.ts$/u;
export const verdictTargetMs = 300_000;
export const verdictPlannedMs = 240_000;
export const gateTailMs = 35_000;
export const workEndsByMs = verdictPlannedMs - gateTailMs;

export const evidenceBudgetBytes = 150 * 1024 * 1024;

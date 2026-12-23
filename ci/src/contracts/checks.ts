export type CheckStep = {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly needsAppsBuild: boolean;
  readonly needsAppsNextInstall?: true;
  readonly suiteResults?: string;
};

export const checkSteps: ReadonlyArray<CheckStep> = [
  {
    id: "conflict-markers",
    name: "conflict markers",
    command: "node scripts/check-conflict-markers.ts",
    needsAppsBuild: false,
  },
  {
    id: "css-apply",
    name: "CSS @apply wrappers",
    command: "node scripts/check-css-apply.ts",
    needsAppsBuild: false,
  },
  {
    id: "dependency-patches",
    name: "dependency patches",
    command: "bun run patches:check",
    needsAppsBuild: false,
  },
  {
    id: "engine-refusals",
    name: "engine refusals",
    command: "node scripts/check-engine-refusals.ts",
    needsAppsBuild: false,
  },
  {
    id: "lockfile",
    name: "lockfile",
    command: "bun run lockfile:check",
    needsAppsBuild: false,
  },
  {
    id: "exact-versions",
    name: "exact versions",
    command: "bun run versions:check",
    needsAppsBuild: false,
  },
  { id: "format", name: "format", command: "bun run format:check", needsAppsBuild: false },
  { id: "lint", name: "lint", command: "bun run lint", needsAppsBuild: false },
  {
    id: "typecheck",
    name: "typecheck",
    command: "bun run typecheck",
    needsAppsBuild: false,
    needsAppsNextInstall: true,
  },
  {
    id: "browser-core",
    name: "browser policy, relay and recovery",
    command:
      "bunx --no-install vitest run --config playground/browser-session/vitest.config.ts playground/browser-session/core.test.ts playground/browser-session/direct.test.ts",
    needsAppsBuild: false,
  },
  {
    id: "host-protocols",
    name: "host protocols",
    command: "bun run apps:protocols",
    needsAppsBuild: false,
  },
  {
    id: "app-telemetry",
    name: "app telemetry",
    command: "bun run apps:telemetry",
    needsAppsBuild: false,
  },
  { id: "api-errors", name: "API errors", command: "bun run api:errors", needsAppsBuild: false },
  {
    id: "surface-snapshots",
    name: "surface snapshots",
    command: "bun run surface:check",
    needsAppsBuild: true,
    suiteResults: ".lab/surface",
  },

  {
    id: "browser-scripts",
    name: "browser scripts",
    command: "node packages/apps/scripts/browser-scripts.ts --check",
    needsAppsBuild: false,
  },
  {
    id: "skill-texts",
    name: "Executor skill texts",
    command: "node packages/app-templates/scripts/executor-intro.ts --check",
    needsAppsBuild: false,
  },

  {
    id: "apps-next-skill-samples",
    name: "apps 2 skill samples",
    command: "node packages/apps-next/testing/skill-samples.ts --check",
    needsAppsBuild: false,
  },
  {
    id: "apps-next-reference",
    name: "apps 2 framework reference",
    command: "node packages/apps-next/scripts/reference.mjs --check",
    needsAppsBuild: false,
    needsAppsNextInstall: true,
  },
  {
    id: "apps-next-pins",
    name: "apps 2 pins",
    command: "node scripts/check-apps-pins.ts",
    needsAppsBuild: false,
  },
  {
    id: "apps-platform-copies",
    name: "new-format platform copies",
    command: "node apps/hosted/cloud/scripts/check-apps-platform-copies.ts",
    needsAppsBuild: false,
  },
  {
    id: "apps-off-document",
    name: "new format off: whole API documents",
    command: "bun scripts/check-apps-off-document.ts",
    needsAppsBuild: false,
  },
  {
    id: "apps-subpath-dependencies",
    name: "apps' subpath dependencies",
    command: "node scripts/check-apps-subpath-dependencies.ts",
    needsAppsBuild: false,
  },
  {
    id: "view-crossings",
    name: "view crossings",
    command: "node scripts/check-view-crossings.ts",
    needsAppsBuild: false,
  },
  {
    id: "exported-words",
    name: "words kept out of the public export",
    command: "node scripts/check-exported-words.ts",
    needsAppsBuild: false,
  },
  {
    id: "apps-host-approval-lifetime",
    name: "app host approval lifetime",
    command: "node scripts/check-apps-host-approval-lifetime.ts",
    needsAppsBuild: false,
  },
  {
    id: "search-targets",
    name: "search targets and unlinked accounts are the app host's",
    command: "node scripts/check-search-targets.ts",
    needsAppsBuild: false,
  },
  {
    id: "lint-rule-fixtures",
    name: "lint rule fixtures",
    command: "node scripts/check-lint-rules.ts",
    needsAppsBuild: false,
  },

  {
    id: "test-policy",
    name: "test policy",
    command: "bun run tests:check",
    needsAppsBuild: false,
  },
  {
    id: "proof-contract",
    name: "proof contract",
    command: "node ci/scripts/check-proof-contract.ts",
    needsAppsBuild: false,
  },
  {
    id: "plan-loads",
    name: "plan loads without dependencies",
    command: "node ci/scripts/check-plan-loads.ts",
    needsAppsBuild: false,
  },
  {
    id: "release-environments",
    name: "release environments and Docker stores",
    command: "node ci/scripts/check-release-environments.ts",
    needsAppsBuild: false,
  },
  {
    id: "public-export",
    name: "public export content",
    command: "node ci/scripts/check-public-export.ts",
    needsAppsBuild: false,
  },
  {
    id: "remote-upload",
    name: "remote upload rules",
    command: "node scripts/remote.ts upload-check",
    needsAppsBuild: false,
  },
  {
    id: "release-images",
    name: "release images by digest",
    command: "node ci/scripts/check-release-images.ts",
    needsAppsBuild: false,
  },
  {
    id: "feature-map",
    name: "feature map",
    command: "bun run features:check",
    needsAppsBuild: false,
  },
  {
    id: "doc-references",
    name: "documentation references",
    command: "node scripts/check-docs.ts",
    needsAppsBuild: false,
  },
  {
    id: "auth-security",
    name: "Better Auth security",
    command: "bun run auth:security",
    needsAppsBuild: false,
  },
  {
    id: "workflows",
    name: "GitHub Actions workflows",
    command: "node scripts/check-workflows.ts",
    needsAppsBuild: false,
  },
  {
    id: "apps-version",
    name: "apps version",
    command: "node scripts/offline.ts node scripts/releases/apps-recorded.ts",
    needsAppsBuild: true,
  },
  {
    id: "cloud-build",
    name: "Cloud Workers and sites",
    command:
      "node scripts/offline.ts sh -c 'export EXECUTOR_PUBLISHED_RELEASE=2.0.0-beta.0 && bun run hosted:cloud:worker-sizes && bun run site:links && bun run docs:audit'",
    needsAppsBuild: true,
  },
];

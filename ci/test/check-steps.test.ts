import { expect } from "@effect/vitest";
import { tests } from "@executor-js/lab";
import { runCheck, type CheckId, type CheckInput } from "@executor-js/test-policy";
import { Effect } from "effect";
import declarations from "./check-steps.verifies.ts";

const fails =
  (check: CheckId, input: CheckInput, ...named: ReadonlyArray<string>) =>
  () =>
    Effect.gen(function* () {
      const run = yield* runCheck(check, input);
      for (const name of named) expect(run.output).toContain(name);
      expect(run.exitCode).not.toBe(0);
    });

const passes =
  (check: CheckId, input: CheckInput, ...named: ReadonlyArray<string>) =>
  () =>
    Effect.gen(function* () {
      const run = yield* runCheck(check, input);
      for (const name of named) expect(run.output).toContain(name);
      expect(run.exitCode).toBe(0);
    });

const installed = "node_modules/.bun/fixture@1.0.0/node_modules/fixture";
const fixturePatch = [
  "diff --git a/index.js b/index.js",
  "--- a/index.js",
  "+++ b/index.js",
  "@@ -1 +1 @@",
  "-export const answer = 1;",
  "+export const answer = 42;",
  "",
].join("\n");
const fixturePackage = (selector: string) => ({
  "package.json": JSON.stringify({ patchedDependencies: { [selector]: "patches/fixture.patch" } }),
  "patches/fixture.patch": fixturePatch,
  [`${installed}/package.json`]: JSON.stringify({ name: "fixture", version: "1.0.0" }),
  [`${installed}/index.js`]: "export const answer = 1;\n",
});

const fixtureCopy = (folder: string, answer: number) => ({
  [`node_modules/.bun/${folder}/node_modules/fixture/package.json`]: JSON.stringify({
    name: "fixture",
    version: "1.0.0",
  }),
  [`node_modules/.bun/${folder}/node_modules/fixture/index.js`]: `export const answer = ${answer};\n`,
});
const linkedAndLeftOver = (linked: number, leftOver: number): CheckInput => ({
  files: {
    "package.json": JSON.stringify({
      patchedDependencies: { "fixture@1.0.0": "patches/fixture.patch" },
    }),
    "patches/fixture.patch": fixturePatch,
    ...fixtureCopy("fixture@1.0.0+linked", linked),
    ...fixtureCopy("fixture@1.0.0+left", leftOver),
  },
  symlinks: {
    "node_modules/fixture": "node_modules/.bun/fixture@1.0.0+linked/node_modules/fixture",
  },
});

const gatePlanner = "ci/src/implementation/gate";

tests(declarations, {
  "conflict-marker-in-markdown": fails(
    "conflict-markers",
    { files: { "notes.md": "a\n<<<<<<< ours\nb\n=======\nc\n>>>>>>> theirs\n" } },
    "notes.md:2: <<<<<<< ours",
    "notes.md:6: >>>>>>> theirs",
  ),
  "patch-not-applied": fails(
    "dependency-patches",
    { files: fixturePackage("fixture@1.0.0") },
    "fixture@1.0.0: not applied",
  ),
  "patch-for-uninstalled-version": fails(
    "dependency-patches",
    { files: fixturePackage("fixture@2.0.0") },
    "fixture@2.0.0: no installed copy has this version (installed: 1.0.0)",
  ),
  "patch-judged-where-linked": () =>
    Effect.gen(function* () {
      yield* passes(
        "dependency-patches",
        linkedAndLeftOver(42, 1),
        "All 1 dependency patches are applied. Not judged: 1 copy left over from an earlier install",
      )();
      yield* fails(
        "dependency-patches",
        linkedAndLeftOver(1, 42),
        "fixture@1.0.0: not applied",
        "fixture@1.0.0+linked",
      )();
    }),
  "unclassified-engine-refusal": fails(
    "engine-refusals",
    {
      files: {
        "package.json": JSON.stringify({
          patchedDependencies: {
            "@alchemy.run/cloudflare-runtime@1.0.0": "patches/runtime.patch",
          },
        }),
        "patches/runtime.patch": [
          "diff --git a/engine.js b/engine.js",
          "--- a/engine.js",
          "+++ b/engine.js",
          "@@ -1,1 +1,3 @@",
          "+if (timestamp < now) {",
          '+  throw new Error("This sleep ended before it began");',
          "+}",
          "",
        ].join("\n"),
      },
    },
    'patches/runtime.patch: the engine refuses a past time with "This sleep ended before it began", classed "unclassified"',
  ),
  "range-dependency": fails(
    "exact-versions",
    {
      files: {
        "package.json": JSON.stringify({ name: "example", dependencies: { "left-pad": "^1.3.0" } }),
      },
    },
    'package.json dependencies.left-pad: "^1.3.0"',
  ),
  "lock-behind-workspace-version": fails(
    "lockfile",
    {
      files: {
        "package.json": JSON.stringify({ name: "fixture", workspaces: ["a"] }),
        "a/package.json": JSON.stringify({ name: "a", version: "2.0.0" }),
        "bun.lock": [
          "{",
          '  "lockfileVersion": 2,',
          '  "configVersion": 1,',
          '  "workspaces": {',
          '    "": {',
          '      "name": "fixture",',
          "    },",
          '    "a": {',
          '      "name": "a",',
          '      "version": "1.0.0",',
          "    },",
          "  },",
          '  "packages": {',
          '    "a": ["a@workspace:a"],',
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    },
    '-      "version": "1.0.0",',
    '+      "version": "2.0.0",',
    "bun.lock is not what `bun install` writes",
  ),
  "unformatted-file": fails(
    "format",
    { copies: [".oxfmtrc.json"], files: { "src/answer.ts": "export const answer = {value:42}\n" } },
    "src/answer.ts",
  ),
  "unused-suppression": fails(
    "lint",
    {
      links: [".oxlintrc.jsonc"],
      files: {
        "packages/example/src/answer.ts":
          "// oxlint-disable-next-line no-console\nexport const answer = 42;\n",
      },
    },
    "packages/example/src/answer.ts",
    "Unused oxlint-disable directive",
  ),
  "explicit-any": fails(
    "lint",
    {
      links: [".oxlintrc.jsonc"],
      files: { "packages/example/src/answer.ts": "export const answer: any = 42;\n" },
    },
    "packages/example/src/answer.ts",
    "typescript(no-explicit-any)",
  ),
  "package-imports-a-server": fails(
    "lint",
    {
      links: [".oxlintrc.jsonc"],
      files: {
        "packages/example/src/server.ts":
          'export { makeLocalServer } from "@executor-js/local-server/node";\n',
      },
    },
    "packages/example/src/server.ts",
    "eslint(no-restricted-imports)",
    "must not import a server",
  ),
  "lucide-icon": fails(
    "lint",
    {
      links: [".oxlintrc.jsonc"],
      files: {
        "apps/example/src/icon.ts": 'export { Check } from "lucide-react";\n',
      },
    },
    "apps/example/src/icon.ts",
    "eslint(no-restricted-imports)",
    "Hugeicons",
  ),
  "type-error": fails(
    "typecheck",
    {
      links: ["node_modules"],
      copies: ["tsconfig.json", "apps/docs/tsconfig.json"],
      files: { "apps/docs/broken.ts": 'export const count: number = "three";\n' },
    },
    "apps/docs/broken.ts(1,14): error TS2322",
  ),
  "released-protocol-changed": fails(
    "host-protocols",
    {
      copies: ["packages/apps/protocols"],
      edits: {
        "packages/apps/protocols/13.json": (text) => {
          const snapshot = JSON.parse(text) as { messages: Record<string, unknown> };
          delete snapshot.messages.invocation;
          return JSON.stringify(snapshot, null, 2);
        },
      },
    },
    "Released protocol 13 changed (invocation)",
  ),
  "late-browser-upload": fails(
    "browser-core",
    {
      links: ["node_modules", "packages", "playground/browser-session/vitest.config.ts"],
      copies: [
        "playground/browser-session/snapshots.test.ts",
        "playground/browser-session/direct-site.ts",
        "playground/browser-session/fixtures.ts",
        "apps/hosted/cloud/browser/snapshots.ts",
        "apps/hosted/cloud/browser/worker.ts",
      ],
      edits: {
        "apps/hosted/cloud/browser/snapshots.ts": (text) =>
          text.replace("result && (await erased())", "false"),
      },
    },
    "fences a hosted upload",
  ),
  "stale-browser-scripts": fails(
    "browser-scripts",
    {
      links: ["packages/apps/scripts", "packages/apps/src/browser"],
      files: {
        "packages/apps/src/implementation/browser-scripts.gen.ts":
          'export const appWatchSource = "";\n',
      },
    },
    "browser-scripts.gen.ts is stale",
  ),
  "skill-over-line-limit": fails(
    "skill-texts",
    {
      links: ["packages/app-templates/scripts", "packages/apps-next/skills"],
      copies: ["packages/app-templates/executor"],
      edits: {
        "packages/app-templates/executor/skills/executor/SKILL.md": (text) =>
          `${text}${"\nOne more line an agent has to read.".repeat(60)}\n`,
      },
    },
    "skills/executor/SKILL.md has",
    "over its limit of 48",
  ),
  "skill-header-unreadable": fails(
    "skill-texts",
    {
      links: ["packages/app-templates/scripts", "packages/app-templates/executor"],
      copies: ["packages/apps-next/skills"],
      edits: {
        "packages/apps-next/skills/app-authoring/SKILL.md": (text) =>
          text.replace(/^description: "(.*)"$/mu, "description: $1"),
      },
    },
    "skills/app-authoring/SKILL.md",
  ),
  "test-without-declarations": fails(
    "test-policy",
    {
      links: ["policy", "surface", ".oxlintrc.jsonc"],
      files: { "apps/example/test/thing.test.ts": "export {};\n" },
    },
    "apps/example/test/thing.test.ts: has no thing.verifies.ts",
  ),
  "ci-entry-imports-a-package": fails(
    "plan-loads",
    {
      links: ["ci/scripts/check-plan-loads.ts"],
      files: {
        "ci/src/cli.ts": 'import { Effect } from "effect";\n\nexport const cli = Effect.void;\n',
        [`${gatePlanner}/plan.ts`]: "export {};\n",
        [`${gatePlanner}/plan-render.ts`]: "export {};\n",
        [`${gatePlanner}/forge-github-env.ts`]: "export {};\n",
        "journeys/src/index.ts": "export {};\n",
      },
    },
    "bun run ci, its gate-plan and its install run before any install",
    "Cannot find package 'effect'",
  ),
  "journey-surface-without-evidence": fails(
    "proof-contract",
    {
      links: [
        "node_modules",
        "lab",
        "packages",
        "package.json",
        "ci/package.json",
        "journeys/package.json",
      ],
      copies: ["ci/src", "ci/scripts", "journeys/src"],
      edits: {
        "ci/src/contracts/proof-manifest.ts": (text) =>
          text.replace(
            'surface === "api"\n        ? "api-transcript"',
            'surface === "none"\n        ? "api-transcript"',
          ),
      },
    },
    "api-apps.list-local (surface local-api) yields no evidence the proof can carry",
  ),
  "planner-imports-a-package": fails(
    "plan-loads",
    {
      links: ["ci/scripts/check-plan-loads.ts"],
      files: {
        [`${gatePlanner}/plan.ts`]:
          'import { Effect } from "effect";\n\nexport const plan = Effect.void;\n',
        [`${gatePlanner}/plan-render.ts`]: "export {};\n",
        [`${gatePlanner}/forge-github-env.ts`]: "export {};\n",
        "journeys/src/index.ts": "export {};\n",
      },
    },
    "must load with no dependencies",
    "Cannot find package 'effect'",
  ),
  "doc-names-missing-script": fails(
    "doc-references",
    {
      links: ["ci/src/cli.ts"],
      files: {
        "package.json": JSON.stringify({ scripts: { build: "true" } }),
        "AGENTS.md": "# Working here\n\nBuild with `bun run biuld` before pushing.\n",
      },
    },
    "AGENTS.md:3: runs bun run biuld, which is not a script in the root package.json",
  ),
  "doc-names-missing-path": fails(
    "doc-references",
    {
      links: ["ci/src/cli.ts"],
      files: {
        "package.json": JSON.stringify({ scripts: {} }),
        "notes/here.md": "# Here\n",
        "AGENTS.md": "# Working here\n\nRead `notes/here.md`, then `notes/gone.md`.\n",
      },
    },
    "AGENTS.md:3: names notes/gone.md, which is not a file in the repository",
  ),
  "doc-names-unknown-ci-tool": fails(
    "doc-references",
    {
      links: ["ci/src/cli.ts"],
      files: {
        "package.json": JSON.stringify({ scripts: { ci: "node ci/src/cli.ts" } }),
        "AGENTS.md": "# Working here\n\nAfter pushing, run `bun run ci verdikt --pr 1`.\n",
      },
    },
    "AGENTS.md:3: runs bun run ci verdikt, which bun run ci --help does not list",
  ),
  "apps-changed-without-bump": fails(
    "apps-version",
    {
      files: {
        "packages/apps/dist/package.json": JSON.stringify({ name: "apps", version: "1.0.0" }),
        "packages/apps/dist/index.js": "export const answer = 42;\n",
        "packages/apps/released.json": JSON.stringify({ "1.0.0": "sha256-recorded-before" }),
      },
    },
    "The apps package built here differs from apps@1.0.0 as packages/apps/released.json records it",
  ),
  "apps-version-not-recorded": fails(
    "apps-version",
    {
      files: {
        "packages/apps/dist/package.json": JSON.stringify({ name: "apps", version: "1.0.1" }),
        "packages/apps/dist/index.js": "export const answer = 42;\n",
        "packages/apps/released.json": JSON.stringify({ "1.0.0": "sha256-recorded-before" }),
      },
    },
    "packages/apps/released.json has no entry for apps@1.0.1",
    "bun run apps:record",
  ),
  "workflow-unknown-key": fails(
    "workflows",
    {
      files: {
        ".github/workflows/build.yml":
          "on: push\njobs:\n  build:\n    runs-on: ubuntu-24.04\n    step:\n      - run: echo built\n",
      },
    },
    ".github/workflows/build.yml: does not match GitHub's workflow syntax at /jobs/build",
  ),
  "workflow-download-names-no-attempt": fails(
    "workflows",
    {
      files: {
        ".github/workflows/build.yml":
          "on: push\njobs:\n  make:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: actions/upload-artifact@v4\n        with:\n          name: gate-checks\n          path: report.json\n  read:\n    runs-on: ubuntu-24.04\n    needs: make\n    steps:\n      - uses: actions/download-artifact@v4\n        with:\n          pattern: gate-*\n",
      },
    },
    ".github/workflows/build.yml: job read downloads gate-*, which job make uploads as gate-checks in every attempt of a run, without naming github.run_attempt",
  ),
  "workflow-needs-unknown-job": fails(
    "workflows",
    {
      files: {
        ".github/workflows/build.yml":
          "on: push\njobs:\n  test:\n    runs-on: ubuntu-24.04\n    needs: biuld\n    steps:\n      - run: echo tested\n",
      },
    },
    ".github/workflows/build.yml: job test needs biuld, which is not a job of this workflow",
  ),
  "css-apply-wrapper": fails(
    "css-apply",
    {
      files: {
        "packages/ui/src/implementation/button.css": ".btn {\n  @apply px-2 py-1;\n}\n",
      },
    },
    "packages/ui/src/implementation/button.css:2: @apply px-2 py-1;",
  ),
  "ts-comment-in-product": fails(
    "lint",
    {
      links: [".oxlintrc.jsonc"],
      files: {
        "packages/example/src/answer.ts": "// @ts-ignore\nexport const answer: number = '42';\n",
      },
    },
    "packages/example/src/answer.ts",
    "typescript(ban-ts-comment)",
  ),
});

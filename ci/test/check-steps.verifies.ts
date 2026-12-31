import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-check-steps",
  kind: "check",
  tests: {
    "conflict-marker-in-markdown": {
      title: "a merge conflict marker left in a Markdown file is named with its line",
      check: "conflict-markers",
    },
    "patch-not-applied": {
      title: "a dependency patch missing from the installed copy is named",
      check: "dependency-patches",
    },
    "patch-for-uninstalled-version": {
      title: "a patch whose selector names a version that is not installed is named",
      check: "dependency-patches",
    },
    "patch-judged-where-linked": {
      title:
        "a dependency patch is judged in the copy node_modules links to: missing there it is named, and a copy left over from an earlier install is not judged",
      check: "dependency-patches",
    },
    "unclassified-engine-refusal": {
      title:
        "a runtime patch refusing a past sleep in words the SDK does not class as past is named",
      check: "engine-refusals",
    },
    "range-dependency": {
      title: "a dependency given as a range is named with its manifest and field",
      check: "exact-versions",
    },
    "lock-behind-workspace-version": {
      title: "a workspace version changed without bun.lock fails with the lock's diff",
      check: "lockfile",
    },
    "unformatted-file": {
      title: "a file oxfmt would change fails the format step",
      check: "format",
    },
    "unused-suppression": {
      title: "a lint suppression that suppresses nothing fails the lint step",
      check: "lint",
    },
    "explicit-any": {
      title: "an explicit any fails the lint step",
      check: "lint",
    },
    "package-imports-a-server": {
      title: "a shared package importing a server fails the lint step",
      check: "lint",
    },
    "lucide-icon": {
      title: "a Lucide icon import fails the lint step",
      check: "lint",
    },
    "type-error": {
      title: "a type error in a checked project is named with its file and line",
      check: "typecheck",
    },
    "released-protocol-changed": {
      title: "a change to a released host protocol's record is named with the protocol and message",
      check: "host-protocols",
    },
    "late-browser-upload": {
      title: "the browser checks reject a snapshot store that resurrects deleted profiles",
      check: "browser-core",
    },
    "stale-browser-scripts": {
      title: "a generated browser script that no longer matches its source is named",
      check: "browser-scripts",
    },
    "skill-over-line-limit": {
      title: "an Executor skill longer than its line limit is named with the limit",
      check: "skill-texts",
    },
    "skill-header-unreadable": {
      title: "an app-authoring skill whose header is not YAML is named",
      check: "skill-texts",
    },
    "test-without-declarations": {
      title: "a test file with no .verifies.ts beside it is named",
      check: "test-policy",
    },
    "ci-entry-imports-a-package": {
      title: "bun run ci's dispatcher importing a package fails the plan-loads step",
      check: "plan-loads",
    },
    "journey-surface-without-evidence": {
      title:
        "a declared journey whose surface's kind has no evidence type in the proof contract fails the proof-contract step, named",
      check: "proof-contract",
    },
    "planner-imports-a-package": {
      title: "a gate planner module that imports a package fails the plan-loads step",
      check: "plan-loads",
    },
    "doc-names-missing-script": {
      title: "documentation that runs a bun run script package.json lacks is named with its line",
      check: "doc-references",
    },
    "doc-names-missing-path": {
      title:
        "documentation that names a repository path that does not exist is named with its line",
      check: "doc-references",
    },
    "doc-names-unknown-ci-tool": {
      title: "documentation that runs a bun run ci tool the entry point does not list is named",
      check: "doc-references",
    },
    "workflow-unknown-key": {
      title: "a workflow key GitHub's syntax does not have is named with its file and place",
      check: "workflows",
    },
    "apps-changed-without-bump": {
      title: "an apps package whose built content differs from what its version records is named",
      check: "apps-version",
    },
    "apps-version-not-recorded": {
      title: "an apps version with no recorded content is named with the command that records it",
      check: "apps-version",
    },
    "workflow-download-names-no-attempt": {
      title:
        "a workflow job that downloads an artifact another job of the same workflow uploads, without naming the run attempt, is named, since a re-run would read an earlier attempt's copy",
      check: "workflows",
    },
    "workflow-needs-unknown-job": {
      title: "a workflow job that needs a job the workflow does not have is named",
      check: "workflows",
    },
    "css-apply-wrapper": {
      title: "a CSS file under apps/ or packages/ using @apply is named with its line",
      check: "css-apply",
    },
    "ts-comment-in-product": {
      title: "a @ts-ignore comment in product source fails the lint step",
      check: "lint",
    },
  },
} as const satisfies TestFile;

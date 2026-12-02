import type { CheckId, UnprovenCheck } from "./contracts/test.ts";

export const unprovenChecks: Partial<Record<CheckId, UnprovenCheck>> = {
  "apps-host-approval-lifetime": {
    why: "it compares two constants the app host and the SDK import by fixed path, so a violating input is a change to either product constant; it has no small input",
  },
  "apps-next-pins": {
    why: "it reads every new-format app under packages/apps-next by fixed path, so a violating input is a stale pin in a test app; it came with Apps V2 from main, whose proof was an e2e scenario kept at the pre-ci-revamp tag, and a check test comes with the port of those scenarios",
  },
  "apps-next-reference": {
    why: "it regenerates the apps 2 framework reference from packages/apps-next by fixed path, so a violating input is a change to the framework's public types; it came with Apps V2 from main without a check test",
  },
  "apps-next-skill-samples": {
    why: "it compares the authoring skill's code blocks with their compiled samples by fixed path, so a violating input is an edited skill document; it came with Apps V2 from main without a check test",
  },
  "apps-off-document": {
    why: "it imports the three products' API documents by fixed path and compares them with recorded ones, so a violating input needs a product endpoint added with the new format off; it has no small input",
  },
  "apps-platform-copies": {
    why: "it compares Cloud's modules with the new-format platform's copies of them by fixed path, so a violating input is an edit to one side; it came with Apps V2 from main, whose proof was an e2e scenario kept at the pre-ci-revamp tag",
  },
  "apps-subpath-dependencies": {
    why: "it reads the apps package's manifests and imports by fixed path, so a violating input is a root import of an apps dependency; it came with Apps V2 from main without a check test",
  },
  "executor/no-file-url-pathname": {
    why: "it came with Apps V2 from main, whose fixtures for it are run by the lint-rule-fixtures check, not by a test; a case in ci/test/lint-rules.test.ts comes with the port of main's scenarios from the pre-ci-revamp tag",
  },
  "exported-words": {
    why: "it reads the tracked files and the public export's lists by fixed path, so a violating input is a kept-out word in an exported file; it came from main, whose proof was an e2e scenario kept at the pre-ci-revamp tag",
  },
  "lint-rule-fixtures": {
    why: "it runs Oxlint over fixtures written in scripts/check-lint-rules-fixtures.ts, so a violating input is a fixture the rule misreads; it came with Apps V2 from main without a check test",
  },
  "search-targets": {
    why: "it reads the product's source by fixed path, so a violating input is a product module outside the app host giving search an explicit target; it came with Apps V2 from main without a check test",
  },
  "view-crossings": {
    why: "it builds a TypeScript program over the product's app views by fixed path and proves itself on its own fixtures in scripts/check-view-crossings-fixtures.ts, not in a test; it came with Apps V2 from main",
  },
  "api-errors": {
    why: "it imports the three products' API definitions by fixed path, so a violating input needs a product endpoint whose error carries no message; it has no small input",
  },
  "app-telemetry": {
    why: "it builds a TypeScript program over the apps package's fixed entry points, so a violating input needs a span name in the published framework itself; it has no small input",
  },
  "auth-security": {
    why: "it checks the installed better-auth package itself, with the repository's patches applied, so a violating input is a better-auth without those patches; it needs a second install of the package, not a small input",
  },
  "cloud-build": {
    why: "it builds every Cloud Worker and the sites as a deploy does, about a minute, so a violating input is a Worker over its budget or a broken link in a built site; a test of it needs the size comparison and the link check run on given build output",
  },
  "feature-map": {
    why: "the journeys workstream's script reads the feature map and journeys it imports by fixed path, so a violating input needs a change to journeys/src",
  },
  "surface-snapshots": {
    why: "it boots Local and self-host and migrates Cloud to render what the code serves, so one run takes about a minute; a test of it needs the renderer split from the snapshot comparison",
  },
};

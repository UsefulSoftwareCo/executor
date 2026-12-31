import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-gate-run",
  kind: "invariant",
  tests: {
    "crashed-tests-are-not-recorded-or-reused": {
      title: "a test run that crashed before executing tests is neither recorded nor reused",
      invariant: "gate-test-crashes-are-not-cached",
    },
    "real-failures-stay-reused": {
      title: "a real test failure keeps the gate's failure reuse behavior",
      invariant: "gate-real-test-failures-stay-cached",
    },
    "passes-stay-reused": {
      title: "a passing test result keeps the gate's pass reuse behavior",
      invariant: "gate-passes-stay-cached",
    },
    "a-build-runs-again-when-a-step-needs-its-files": {
      title:
        "a build that passed on another machine runs again when a step that needs its files runs, and is reused when none does",
      invariant: "gate-reuses-a-build-only-when-nothing-needs-its-files",
    },
  },
} as const satisfies TestFile;

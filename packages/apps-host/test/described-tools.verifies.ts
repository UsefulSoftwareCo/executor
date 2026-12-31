import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-described-tools",
  kind: "invariant",
  tests: {
    "existing-names-are-read-alone": {
      title:
        "describing up to 20 existing tools of an app reads those tools in one statement and never the app's whole list",
      invariant: "apps-host-describe-reads-only-its-tools",
    },
    "same-answer-as-from-the-whole-list": {
      title:
        "describe answers exact, repeated, misspelled and impossible names of shared, per-member, restricted, broken and undeployed apps as it does from each app's whole list, and asks no app for its list more often",
      invariant: "apps-host-describe-answers-as-from-the-whole-list",
    },
  },
} as const satisfies TestFile;

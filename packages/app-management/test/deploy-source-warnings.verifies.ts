import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-deploy-source-warnings",
  kind: "invariant",
  tests: {
    "a-failed-comparison-costs-no-deploy": {
      title:
        "a deploy answers its own result, with a warning that nothing was compared, when reading the sources fails, never ends or finds them too large, and once it is done it waits at most two seconds for them",
      invariant: "app-management-comparison-never-costs-a-deploy",
    },
    "long-lines-cost-no-more-than-code": {
      title:
        "comparing sources whose changed lines are thousands of characters long takes no longer than comparing as much ordinary code",
      invariant: "app-management-comparison-time-is-bounded",
    },
    "a-version-with-the-change-is-not-warned-about": {
      title:
        "a version that keeps, extends or edits the unsaved change is not warned about, and one made on the saved source is, whatever the change was",
      invariant: "app-management-warns-only-of-left-out-changes",
    },
  },
} as const satisfies TestFile;

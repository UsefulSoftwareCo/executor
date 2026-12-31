import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-executor-1-service",
  kind: "invariant",
  tests: {
    "only-the-removed-program-moves": {
      title:
        "a background service that starts an Executor 1 program npm removed starts the launcher's copy, with everything else in its definition unchanged; any other service stays as it is",
      invariant: "executor-1-service-moves-only-from-removed-npm-programs",
    },
  },
} as const satisfies TestFile;

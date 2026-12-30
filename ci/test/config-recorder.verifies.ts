import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-config-recorder",
  kind: "invariant",
  tests: {
    "environment-copies-are-not-reads": {
      title:
        "copying the whole environment, as code does to start a child process, records no setting, while reading one key or checking for it still does",
      invariant: "config-surface-ignores-environment-copies",
    },
  },
} as const satisfies TestFile;

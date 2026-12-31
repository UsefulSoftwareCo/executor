import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-kept-source",
  kind: "invariant",
  tests: {
    "a-running-app-has-source-and-versions": {
      title:
        "the files of a new-format app's running version and of an earlier one are read, and both are listed, only for the version owner asked for, while an app that runs nothing is still not deployed",
      invariant: "apps-host-running-source-is-read",
    },
  },
} as const satisfies TestFile;

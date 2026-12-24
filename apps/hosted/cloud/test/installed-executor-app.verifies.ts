import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-installed-executor-app",
  kind: "invariant",
  tests: {
    "no-operation-left-out": {
      title:
        "the built-in Executor app leaves out no operation of Cloud's or Self-host's API document, on the current apps package and on the older one installed copies keep",
      invariant: "installed-executor-apps-keep-every-operation",
    },
  },
} as const satisfies TestFile;

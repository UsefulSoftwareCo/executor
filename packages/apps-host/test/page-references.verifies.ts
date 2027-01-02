import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-page-references",
  kind: "invariant",
  tests: {
    "stylesheet-files-named": {
      title:
        "a public page's stylesheet and each file that stylesheet refers to are named when a visitor could not load them, however the reference is written",
      invariant: "apps-host-names-unshared-page-files",
    },
  },
} as const satisfies TestFile;

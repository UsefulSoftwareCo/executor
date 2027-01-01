import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-page-notice",
  kind: "invariant",
  tests: {
    "people-get-a-page": {
      title:
        "a browser opening an app that cannot be shown gets a readable page, and a script asking the same address gets the plain answer",
      invariant: "apps-host-refusals-are-readable-to-people",
    },
  },
} as const satisfies TestFile;

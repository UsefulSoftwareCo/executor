import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-cached-copies",
  kind: "invariant",
  tests: {
    "app-copies-kept-thirty-days": {
      title:
        "a cached copy of an app's build or page is kept for thirty days, and the shared framework's for a year",
      invariant: "cached-app-copies-expire",
    },
  },
} as const satisfies TestFile;

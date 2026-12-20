import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-subrequest-freedom",
  kind: "invariant",
  tests: {
    "more-than-ten-thousand-requests-across-calls": {
      title:
        "an app's calls make more than ten thousand outbound requests between them on one app host and one database, and every request and every call succeeds with the app never started again",
      invariant: "apps-host-no-lifetime-subrequest-budget",
    },
  },
} as const satisfies TestFile;

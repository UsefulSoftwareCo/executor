import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-cancelled-outbound",
  kind: "invariant",
  tests: {
    "a-cancelled-request-is-recorded-as-499": {
      title:
        "a request its app cancelled is traced as 499 without an error, while a service's own answers and requests that could not be sent are traced and reported as before",
      invariant: "cloud-cancelled-app-requests-are-not-errors",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-expected-errors",
  kind: "invariant",
  tests: {
    "one-in-a-hundred-expected-errors": {
      title:
        "about one in a hundred failures of a connected service, a customer's sign-in or an app's own code is reported and says it is a sample, while every failure that can be Executor's is reported",
      invariant: "cloud-reports-every-failure-of-its-own",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-page-errors",
  kind: "invariant",
  tests: {
    "an-unknown-error-has-a-message": {
      title: "an error the Local dashboard has no message for gets the general one",
      invariant: "local-page-errors-unknown-error-has-a-message",
    },
  },
} as const satisfies TestFile;

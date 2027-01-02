import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-page-errors",
  kind: "invariant",
  tests: {
    "an-unknown-error-keeps-the-page": {
      title: "an error the hosted dashboard has no message for shows the general one",
      invariant: "hosted-page-errors-unknown-error-keeps-the-page",
    },
    "app-reads-say-what-happened": {
      title: "a failed read on an app's page shows the message for its error",
      invariant: "hosted-page-errors-app-reads-say-what-happened",
    },
  },
} as const satisfies TestFile;

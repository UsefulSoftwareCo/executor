import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-execute-search",
  kind: "invariant",
  tests: {
    "reads-its-apps-together": {
      title:
        "a program's search over many apps sends no statement for each app, and finds the same tools as the search tool",
      invariant: "program-search-reads-its-apps-together",
    },
    "a-failed-shared-read-loses-no-app": {
      title:
        "when the read a program's search shares between its apps fails, the search still finds every app's tools",
      invariant: "program-search-survives-a-failed-shared-read",
    },
    "an-app-unshared-after-the-read-cannot-be-called": {
      title:
        "an app unshared after a program's search read who may use it cannot be called by that program, while an app still shared can",
      invariant: "program-calls-check-access-again",
    },
  },
} as const satisfies TestFile;

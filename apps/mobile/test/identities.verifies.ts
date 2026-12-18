import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mobile-identities",
  kind: "invariant",
  tests: {
    "grant-isolation": {
      title:
        "Mobile keeps each grant's credentials, actions and notification destinations isolated across identity changes",
      invariant: "mobile-identity-isolation",
    },
  },
} as const satisfies TestFile;

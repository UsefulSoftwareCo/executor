import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-account-field-pattern",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "links-with-a-pattern": {
      title:
        "an account links to an app whose key field declares a pattern, the app reads the key, and a key of another type or length is refused",
      verifies: ["http local POST /dashboard/api/apps/:app/accounts/user/:requirement/connections"],
    },
  },
} as const satisfies TestFile;

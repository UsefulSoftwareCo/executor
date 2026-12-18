import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-account-shown-fields",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "only-values-that-are-not-secret": {
      title:
        "An account's shown fields hold its plain() strings, numbers and booleans, and never a secret string, a raw() field of any type, or an object",
      verifies: [
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
        "http local POST /dashboard/api/apps/:app/accounts/user/:requirement/connections",
        "http local GET /dashboard/api/accounts/:account",
      ],
    },
  },
} as const satisfies TestFile;

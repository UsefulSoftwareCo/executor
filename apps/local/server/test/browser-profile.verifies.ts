import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-browser-profile",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "agents-create-empty-profiles": {
      title:
        "an agent can create and link an empty browser profile, and never an account that needs credentials",
      verifies: [
        "http local POST /account-connect/api/apps/:app/accounts/app/:requirement/browser-profiles",
      ],
    },
  },
} as const satisfies TestFile;

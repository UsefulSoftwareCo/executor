import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-account-connect-link-origin",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "link-uses-browser-origin": {
      title:
        "A connection link created over loopback opens at the configured browser origin, so it works on another device",
      verifies: [
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
        "http local POST /account-connect/api/apps/:app/accounts/app/:requirement/connections",
        "http local POST /account-connect/api/apps/:app/accounts/user/:requirement/connections",
      ],
    },
  },
} as const satisfies TestFile;

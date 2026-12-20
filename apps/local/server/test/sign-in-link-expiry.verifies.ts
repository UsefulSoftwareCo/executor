import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-sign-in-link-expiry",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "accepted-until-last-millisecond": {
      title: "is accepted until the last millisecond of its five minutes",
      verifies: ["http local POST /auth/pair", "http local POST /auth/exchange"],
    },
    "rejected-after-five-minutes": {
      title: "is rejected once five minutes have passed",
      verifies: ["http local POST /auth/exchange", "http local GET /auth/session"],
    },
  },
} as const satisfies TestFile;

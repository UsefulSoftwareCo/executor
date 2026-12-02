import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-auth-api-conformance",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "declared-responses-only": {
      title: "answers generated requests only with declared responses",
      verifies: [
        "http local POST /auth/pair",
        "http local POST /auth/exchange",
        "http local GET /auth/session",
        "http local DELETE /auth/session",
      ],
    },
  },
} as const satisfies TestFile;

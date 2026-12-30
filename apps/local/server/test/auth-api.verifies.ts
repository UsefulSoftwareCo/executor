import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-auth-api",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "pair-issues-link": {
      title: "pair issues a one-use link that expires five minutes later",
      verifies: ["local.open-dashboard/api-pair", "http local POST /auth/pair"],
    },
    "pair-needs-key": {
      title: "pair without the API key or a browser session is PairingUnauthorized",
      verifies: ["http local POST /auth/pair"],
    },
    "pair-unpaired-browser-forbidden": {
      title: "pair from a browser origin without a session is AuthForbidden",
      verifies: ["http local POST /auth/pair"],
    },
    "pair-foreign-origin-forbidden": {
      title: "pair from a foreign origin is AuthForbidden",
      verifies: ["http local POST /auth/pair"],
    },
    "exchange-once": {
      title: "exchange turns a link into a browser session, once",
      verifies: ["http local POST /auth/exchange", "http local GET /auth/session"],
    },
    "exchange-unknown-token-rejected": {
      title: "exchange of a token that was never issued is PairingRejected",
      verifies: ["http local POST /auth/exchange"],
    },
    "exchange-foreign-origin-forbidden": {
      title: "exchange from a foreign origin is AuthForbidden and leaves the link usable",
      verifies: ["http local POST /auth/exchange"],
    },
    "session-foreign-origin-forbidden": {
      title: "session from a foreign origin is AuthForbidden",
      verifies: ["http local GET /auth/session"],
    },
    "logout-ends-session": {
      title: "logout ends the browser session",
      verifies: ["http local DELETE /auth/session", "http local GET /auth/session"],
    },
    "logout-foreign-origin-forbidden": {
      title: "logout from a foreign origin is AuthForbidden and keeps the session",
      verifies: ["http local DELETE /auth/session"],
    },
  },
} as const satisfies TestFile;

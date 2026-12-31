import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-sign-in-expiry",
  kind: "invariant",
  tests: {
    "access-keeps-its-hour": {
      title:
        "access a client can renew works for its full hour although Local's own sign-in behind it expires first, and revoking still ends it",
      invariant: "local-access-outlasts-an-expired-sign-in",
    },
  },
} as const satisfies TestFile;

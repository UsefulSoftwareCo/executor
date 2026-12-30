import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "desktop-sign-in-endpoints",
  kind: "invariant",
  tests: {
    "endpoints-on-the-auth-origin": {
      title:
        "desktop sign-in accepts authorization-server metadata exactly when every endpoint it sends to is on the server's declared auth origin, wherever its dashboard is",
      invariant: "desktop-sign-in-endpoints-on-the-auth-origin",
    },
  },
} as const satisfies TestFile;

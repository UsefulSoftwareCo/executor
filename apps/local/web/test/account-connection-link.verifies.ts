import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-account-connection-link",
  kind: "invariant",
  tests: {
    "opens-the-account-form": {
      title:
        "Connect an account on an apps 2 app opens the form for the connection it started, at the address the dashboard is open at",
      invariant: "connect-an-account-opens-its-form",
    },
  },
} as const satisfies TestFile;

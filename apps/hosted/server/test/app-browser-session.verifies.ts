import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-browser",
  kind: "invariant",
  tests: {
    "isolate-account-origins": {
      title:
        "dashboard launches and standalone sign-in grants keep each saved account on its own app origin",
      invariant: "hosted-app-browser-origins",
    },
  },
} as const satisfies TestFile;

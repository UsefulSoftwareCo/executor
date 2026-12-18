import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "desktop-hosted-identity",
  kind: "invariant",
  tests: {
    "isolate-accounts": {
      title:
        "desktop sign-in and installed apps keep two people in one team separate, including existing launchers and reauthentication",
      invariant: "desktop-hosted-identity-isolation",
    },
  },
} as const satisfies TestFile;

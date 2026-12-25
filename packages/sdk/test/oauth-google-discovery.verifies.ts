import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-google-discovery",
  kind: "invariant",
  tests: {
    "one-lookup": {
      title:
        "Google sign-in reads only Google's authorization server metadata, with the settings that every lookup together gave",
      invariant: "google-sign-in-one-lookup",
    },
  },
} as const satisfies TestFile;

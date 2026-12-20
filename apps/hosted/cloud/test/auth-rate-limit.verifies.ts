import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-auth-limit",
  kind: "invariant",
  tests: {
    "never-off-in-production": {
      title: "the sign-in rate limit is off only in Cloud dev on loopback or on a test stage",
      invariant: "cloud-auth-limit-never-off-in-production",
    },
  },
} as const satisfies TestFile;

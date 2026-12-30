import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-auth-start",
  kind: "invariant",
  tests: {
    "shared-once-started": {
      title: "requests share the sign-in library only once it has started",
      invariant: "cloud-sign-in-library-shared-once-started",
    },
  },
} as const satisfies TestFile;

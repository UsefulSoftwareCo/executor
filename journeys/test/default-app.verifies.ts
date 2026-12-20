import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "journeys-default-app",
  kind: "invariant",
  tests: {
    "refuses-a-recording-that-shows-it": {
      title:
        "features:check refuses a Cloud recording, or a self-host one using the npm registry stand-in, that shows the default app, and accepts one that does not",
      invariant: "journey-recordings-leave-out-the-default-app",
    },
  },
} as const satisfies TestFile;

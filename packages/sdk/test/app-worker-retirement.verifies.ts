import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-app-worker-retirement",
  kind: "invariant",
  tests: {
    "idle-unload": {
      title:
        "an app Worker survives a call across its idle deadline, then unloads cleanly after five idle minutes and cold starts on its next call",
      invariant: "app-worker-idle-unload-ends-cleanly",
    },
  },
} as const satisfies TestFile;

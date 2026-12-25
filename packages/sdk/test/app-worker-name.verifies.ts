import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-app-worker-name",
  kind: "invariant",
  tests: {
    "names-host-modules": {
      title:
        "the name an app Worker is loaded under covers the modules the host loads beside the app, so a changed module is loaded on the next call",
      invariant: "app-worker-named-by-host-modules",
    },
  },
} as const satisfies TestFile;

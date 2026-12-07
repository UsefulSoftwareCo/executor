import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-default-app-origin",
  kind: "surface",
  surfaces: ["self-host-api"],
  tests: {
    "follows-a-new-public-url": {
      title:
        "after a self-host restarts at a new public URL, its default Executor app signs in at that URL and the person's managed key still fills it",
      verifies: ["install.self-host-public-url/default-app-follows"],
    },
  },
} as const satisfies TestFile;

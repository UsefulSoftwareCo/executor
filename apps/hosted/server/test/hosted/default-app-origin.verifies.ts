import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-default-app-origin",
  kind: "surface",
  surfaces: ["self-host-api"],
  tests: {
    "follows-a-new-public-url": {
      title:
        "after a self-host restarts at a new public URL, its default Executor app signs in at that URL and the person's managed key keeps working in it",
      verifies: ["install.self-host-public-url/default-app-follows"],
    },
    "keeps-a-revoked-key-revoked": {
      title:
        "a restart at a new public URL creates no managed key for a person who revoked theirs, and the Executor app's next call does",
      verifies: ["install.self-host-public-url/revoked-key-stays-revoked"],
    },
  },
} as const satisfies TestFile;

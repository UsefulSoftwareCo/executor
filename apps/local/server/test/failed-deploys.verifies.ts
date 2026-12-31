import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-failed-deploys",
  kind: "surface",
  surfaces: ["local-api", "mcp"],
  tests: {
    "a-failed-build-changed-nothing": {
      title:
        "an agent whose deploy is refused or fails to build reads that nothing was created or changed, which is so, and deploys the corrected source to the same app",
      verifies: ["apps.deploy/failed-build-changed-nothing", "http local POST /v1/apps/deploy"],
    },
    "an-app-started-for-a-deploy-reaches-nothing": {
      title:
        "an app that calls out while a deploy starts it to read its requirements reaches no network, binding or cache, so its failed deploy changed nothing",
      verifies: ["apps.deploy/failed-build-changed-nothing"],
    },
    "the-command-line-says-what-was-saved": {
      title:
        "executor apps deploy --files, whose build fails, says that the files were saved as a commit and no version was deployed, instead of that nothing changed",
      verifies: ["apps.deploy/failed-build-changed-nothing"],
    },
    "a-failed-migration-may-have-changed": {
      title:
        "an agent whose deploy fails in the app's migrations reads that the call may have changed data",
      verifies: ["apps.deploy/failed-migration-may-have-changed"],
    },
  },
} as const satisfies TestFile;

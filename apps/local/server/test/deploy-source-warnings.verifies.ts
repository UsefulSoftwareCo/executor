import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-deploy-source-warnings",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "a-left-out-change-comes-back": {
      title:
        "a version made on the saved source while an unsaved change runs is answered with a warning whose call reads that change back, and a version with both changes, once saved, is answered without any",
      verifies: [
        "apps.deploy/files-not-saved-is-said",
        "apps.deploy/left-out-changes-are-named",
        "http local POST /v1/apps/deploy",
        "http local GET /v1/apps/:app/source",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;

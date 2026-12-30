import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-deploy-source-warnings",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "a-left-out-change-comes-back": {
      title:
        "a version made on the saved source while an unsaved change runs is answered with a warning whose call reads that change back, by files and by commit, and a version with both changes, once saved, is answered without any",
      verifies: [
        "apps.deploy/files-not-saved-is-said",
        "apps.deploy/left-out-changes-are-named",
        "http cloud POST /api/organizations/:organization/apps/:app/deploy",
        "http cloud GET /api/organizations/:organization/apps/:app/source",
        "http self-host POST /api/organizations/:organization/apps/:app/deploy",
        "http self-host GET /api/organizations/:organization/apps/:app/source",
      ],
    },
  },
} as const satisfies TestFile;

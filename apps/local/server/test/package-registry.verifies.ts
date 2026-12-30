import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-package-registry",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "no-package-registry": {
      title:
        "Local says it hosts no package registry when an editable app publishes or labels a package version",
      verifies: [
        "publishing.signed-packages/no-package-registry",
        "http local POST /api/apps/:app/package-versions",
        "http local POST /api/app-packages/labels",
        "http local GET /api/app-packages",
      ],
    },
  },
} as const satisfies TestFile;

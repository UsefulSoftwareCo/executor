import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-apps-model",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "agrees-with-model": {
      title:
        "generated sequences of creating, reading, renaming and deleting apps agree with a model of what exists",
      verifies: [
        "apps.create-app/api-create",
        "apps.app-page/api-get",
        "apps.rename-app/api-rename",
        "apps.delete-app/api-delete",
        "apps.browse-apps/api-list",
        "http local POST /v1/apps",
        "http local GET /v1/apps/:app",
        "http local PATCH /v1/apps/:app/name",
        "http local DELETE /v1/apps/:app",
        "http local GET /v1/apps",
      ],
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-missing-app",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "missing-app-answers-not-found": {
      title: "a missing or removed app id answers AppNotFound, and a slug answers RequestInvalid",
      verifies: [
        "apps.app-page/api-get",
        "http cloud GET /api/organizations/:organization/apps/:app",
        "http cloud DELETE /api/organizations/:organization/apps/:app",
        "http self-host GET /api/organizations/:organization/apps/:app",
        "http self-host DELETE /api/organizations/:organization/apps/:app",
      ],
    },
  },
} as const satisfies TestFile;

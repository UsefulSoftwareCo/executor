import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-missing-app",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "missing-app-answers-not-found": {
      title:
        "a missing or removed app id answers AppNotFound, and a slug in its place answers RequestInvalid, with a session or an API key",
      verifies: [
        "apps.app-page/api-get",
        "http cloud GET /api/organizations/:organization/apps/:app",
        "http cloud DELETE /api/organizations/:organization/apps/:app",
        "http cloud GET /api/organizations/:organization/apps/:app/access",
        "http cloud GET /api/organizations/:organization/apps/:app/deployments",
        "http cloud GET /api/organizations/:organization/apps/:app/icon",
        "http cloud GET /api/organizations/:organization/apps/:app/schedules",
        "http cloud GET /api/organizations/:organization/apps/:app/skills",
        "http cloud GET /api/organizations/:organization/apps/:app/tools",
        "http cloud GET /api/organizations/:organization/apps/:app/ui",
        "http cloud GET /api/organizations/:organization/apps/:app/versions",
        "http self-host GET /api/organizations/:organization/apps/:app",
        "http self-host DELETE /api/organizations/:organization/apps/:app",
        "http self-host GET /api/organizations/:organization/apps/:app/access",
        "http self-host GET /api/organizations/:organization/apps/:app/deployments",
        "http self-host GET /api/organizations/:organization/apps/:app/icon",
        "http self-host GET /api/organizations/:organization/apps/:app/schedules",
        "http self-host GET /api/organizations/:organization/apps/:app/skills",
        "http self-host GET /api/organizations/:organization/apps/:app/tools",
        "http self-host GET /api/organizations/:organization/apps/:app/ui",
        "http self-host GET /api/organizations/:organization/apps/:app/versions",
      ],
    },
    "other-organization-app-answers-like-missing": {
      title:
        "an inaccessible private app is forbidden, another organization's app reads as missing, and nonmembers cannot distinguish real from missing apps",
      verifies: [
        "http cloud GET /api/organizations/:organization/apps/:app",
        "http cloud DELETE /api/organizations/:organization/apps/:app",
        "http self-host GET /api/organizations/:organization/apps/:app",
        "http self-host DELETE /api/organizations/:organization/apps/:app",
      ],
    },
  },
} as const satisfies TestFile;

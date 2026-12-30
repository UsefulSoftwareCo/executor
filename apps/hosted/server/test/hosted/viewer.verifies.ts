import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-viewer",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "saved-sessions": {
      title:
        "saved sign-ins expose only display details and cannot be reused after signing out of all accounts",
      verifies: [
        "http cloud * /api/auth/*",
        "http self-host * /api/auth/*",
        "http cloud GET /api/viewer",
        "http self-host GET /api/viewer",
      ],
    },
    "stale-tab": {
      title: "a tab opened by a different team member cannot read or act as the current user",
      verifies: [
        "http cloud * /api/auth/*",
        "http cloud GET /api/viewer",
        "http cloud POST /api/organizations/:organization/groups",
        "http self-host * /api/auth/*",
        "http self-host GET /api/viewer",
        "http self-host POST /api/organizations/:organization/groups",
      ],
    },
  },
} as const satisfies TestFile;

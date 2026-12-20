import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-sign-in-limits",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "people-are-limited-apart": {
      title:
        "people signing in at once from their own addresses do not limit one another, and one address is still limited",
      verifies: ["http cloud * /api/auth/*", "http self-host * /api/auth/*"],
    },
  },
} as const satisfies TestFile;

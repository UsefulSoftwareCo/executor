import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-connection-shared-account",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "personal-accounts-are-optional": {
      title:
        "a member can save a connection that runs an app without a personal account when the app only accepts them, and not when it needs one",
      verifies: [
        "http cloud POST /api/organizations/:organization/mcp-connections",
        "http self-host POST /api/organizations/:organization/mcp-connections",
      ],
    },
  },
} as const satisfies TestFile;

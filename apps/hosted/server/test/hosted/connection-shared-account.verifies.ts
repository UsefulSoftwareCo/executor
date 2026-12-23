import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-connection-shared-account",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "personal-accounts-are-optional": {
      title:
        "a member's connection can run an app on its shared account alone when the app only accepts personal accounts, and not when it needs one",
      verifies: [
        "http cloud POST /api/organizations/:organization/mcp-connections",
        "http self-host POST /api/organizations/:organization/mcp-connections",
      ],
    },
    "every-call-checks-access": {
      title:
        "a connection on a shared account stops running the app once the app needs a personal account, the shared account is unlinked, or the member loses the app",
      verifies: [
        "http cloud POST /api/organizations/:organization/mcp-connections",
        "http self-host POST /api/organizations/:organization/mcp-connections",
      ],
    },
  },
} as const satisfies TestFile;

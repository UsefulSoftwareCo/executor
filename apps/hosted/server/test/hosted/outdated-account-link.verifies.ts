import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-outdated-account-link",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "calls-skip-outdated-accounts": {
      title:
        "after a provider changes, a member's calls use the accounts that fit it, and the outdated ones can still be unlinked",
      verifies: [
        "http cloud POST /api/organizations/:organization/apps/:app/tools/call",
        "http self-host POST /api/organizations/:organization/apps/:app/tools/call",
      ],
    },
  },
} as const satisfies TestFile;

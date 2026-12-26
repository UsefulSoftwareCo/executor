import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-browser-profile",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "editors-create-empty-profiles": {
      title:
        "someone who can edit an app can create and link an empty browser profile, and never an account that needs credentials",
      verifies: [
        "http cloud POST /api/organizations/:organization/apps/:app/accounts/app/:requirement/browser-profiles",
        "http self-host POST /api/organizations/:organization/apps/:app/accounts/app/:requirement/browser-profiles",
      ],
    },
  },
} as const satisfies TestFile;

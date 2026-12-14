import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-webhook-sources-app-removed",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "sweep-outlives-a-removed-app": {
      title:
        "an app deleted while its webhooks are being set up does not stop the background setup of webhooks for the accounts linked to other apps after it",
      verifies: [
        "apps.delete-app/api-delete",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
        "http local POST /dashboard/api/apps/:app/accounts/app/:requirement/connections",
        "http local DELETE /v1/apps/:app",
        "http local GET /v1/apps/:app/webhook-sources",
      ],
    },
  },
} as const satisfies TestFile;

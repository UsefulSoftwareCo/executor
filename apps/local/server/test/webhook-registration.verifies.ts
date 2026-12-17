import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-webhook-registration",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "sweep-outlives-a-removed-app": {
      title: "Deleting an app during webhook setup leaves the next app able to register a webhook",
      verifies: [
        "apps.delete-app/api-delete",
        "automation.webhooks/setup-after-deletion",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
        "http local POST /dashboard/api/apps/:app/accounts/app/:requirement/connections",
        "http local DELETE /v1/apps/:app",
        "http local GET /v1/apps/:app/webhook-sources",
      ],
    },
    "asana-hook-secret": {
      title: "The callback returns X-Hook-Secret only when the app echoes it during registration",
      verifies: [
        "automation.webhooks/registration-handshake",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
        "http local POST /dashboard/api/apps/:app/accounts/app/:requirement/connections",
        "http local GET /v1/apps/:app/webhooks",
        "http local * /api/webhooks/:appId/:subscriptionId",
      ],
    },
  },
} as const satisfies TestFile;

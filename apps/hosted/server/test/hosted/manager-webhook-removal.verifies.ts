import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-manager-webhook-removal",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "clears-member-manual-webhook": {
      title:
        "an app manager can list, remove, read removal instructions for, confirm removal of, and delete an app with another member manual webhook while setup-required secrets stay private to the member",
      verifies: [
        "http cloud GET /api/organizations/:organization/apps/:app/webhooks",
        "http cloud GET /api/organizations/:organization/apps/:app/webhooks/:subscription/setup-link",
        "http cloud DELETE /api/organizations/:organization/apps/:app/webhooks/:subscription",
        "http cloud GET /api/organizations/:organization/webhook-setup/:app/:subscription",
        "http cloud POST /api/organizations/:organization/webhook-setup/:app/:subscription/confirm-removal",
        "http self-host GET /api/organizations/:organization/apps/:app/webhooks",
        "http self-host GET /api/organizations/:organization/apps/:app/webhooks/:subscription/setup-link",
        "http self-host DELETE /api/organizations/:organization/apps/:app/webhooks/:subscription",
        "http self-host GET /api/organizations/:organization/webhook-setup/:app/:subscription",
        "http self-host POST /api/organizations/:organization/webhook-setup/:app/:subscription/confirm-removal",
      ],
    },
  },
} as const satisfies TestFile;

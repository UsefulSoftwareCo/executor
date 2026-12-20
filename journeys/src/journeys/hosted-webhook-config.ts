import type { Journey } from "../contracts/journey.ts";

const cloudWithService = {
  feature: "automation.webhooks",
  surface: "cloud-web",
  instance: "cloud",
  person: "signed-in",
  provider: "github",
} as const;

export const invalid = {
  ...cloudWithService,
  id: "hosted-webhook-config.invalid-cloud",
  title:
    "On Cloud, a webhook configuration that is not a JSON object is refused and nothing is saved",
  proves: ["automation.webhooks/invalid-configuration"],
  checkpoints: [
    {
      id: "refused",
      behavior: "automation.webhooks/invalid-configuration",
      caption: "A JSON array is refused with Enter a JSON object",
    },
    {
      id: "kept",
      behavior: "automation.webhooks/invalid-configuration",
      caption: "After a reload, the configuration is still empty",
    },
  ],
} as const satisfies Journey;

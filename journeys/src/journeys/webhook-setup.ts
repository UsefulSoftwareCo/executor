import type { Journey } from "../contracts/journey.ts";

const localSetup = {
  feature: "automation.webhook-setup",
  surface: "local-web",
  instance: "local",
  provider: "github",
} as const;

export const finish = {
  ...localSetup,
  id: "webhook-setup.finish",
  title:
    "A webhook added by hand at the service is finished in Executor, and stays active when the service drops it",
  proves: [
    "automation.webhook-setup/finish-setup",
    "automation.webhook-setup/no-longer-registered",
  ],
  checkpoints: [
    {
      id: "ready",
      behavior: "automation.webhook-setup/finish-setup",
      caption: "After Finish setup the page says the webhook is ready and to return to the agent",
    },
    {
      id: "active",
      behavior: "automation.webhook-setup/finish-setup",
      caption: "The Webhooks tab lists the subscription as active",
    },
    {
      id: "unchanged",
      behavior: "automation.webhook-setup/no-longer-registered",
      caption:
        "After the service deletes the hook, the Webhooks tab still lists the subscription as active",
    },
  ],
} as const satisfies Journey;

export const cancel = {
  ...localSetup,
  id: "webhook-setup.cancel",
  title: "Cancel setup on a webhook that must be added by hand leaves it not active",
  proves: ["automation.webhook-setup/cancel-setup"],
  checkpoints: [
    {
      id: "cancelled",
      behavior: "automation.webhook-setup/cancel-setup",
      caption: "After Cancel setup the Webhooks tab lists the subscription as disabled",
    },
  ],
} as const satisfies Journey;

export const invalid = {
  ...localSetup,
  id: "webhook-setup.invalid",
  title: "Setup details that are not JSON are refused and setup cannot be finished",
  proves: ["automation.webhook-setup/invalid-input"],
  checkpoints: [
    {
      id: "refused",
      behavior: "automation.webhook-setup/invalid-input",
      caption:
        "Setup details that are not JSON say Enter valid JSON, and Finish setup stays disabled",
    },
  ],
} as const satisfies Journey;

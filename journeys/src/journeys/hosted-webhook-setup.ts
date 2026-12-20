import type { Journey } from "../contracts/journey.ts";

const products = { "self-host": "self-host", cloud: "Cloud" } as const;
const surfaces = { "self-host": "self-host-web", cloud: "cloud-web" } as const;

const setupOn = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    feature: "automation.webhook-setup",
    surface: surfaces[instance],
    instance,
    person: "signed-in",
    provider: "github",
    ...(instance === "self-host" ? { npmRegistry: "stand-in" as const } : {}),
  }) as const;

const finishOn = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    ...setupOn(instance),
    id: `hosted-webhook-setup.finish-${instance}`,
    title: `On ${products[instance]}, a webhook added by hand at the service is finished in Executor, and stays active when the service drops it`,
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
  }) as const satisfies Journey;

export const finish = { selfHost: finishOn("self-host"), cloud: finishOn("cloud") };

const cancelOn = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    ...setupOn(instance),
    id: `hosted-webhook-setup.cancel-${instance}`,
    title: `On ${products[instance]}, cancel setup on a webhook that must be added by hand leaves it not active`,
    proves: ["automation.webhook-setup/cancel-setup"],
    checkpoints: [
      {
        id: "cancelled",
        behavior: "automation.webhook-setup/cancel-setup",
        caption: "After Cancel setup the Webhooks tab lists the subscription as disabled",
      },
    ],
  }) as const satisfies Journey;

export const cancel = { selfHost: cancelOn("self-host"), cloud: cancelOn("cloud") };

const invalidOn = <I extends "self-host" | "cloud">(instance: I) =>
  ({
    ...setupOn(instance),
    id: `hosted-webhook-setup.invalid-${instance}`,
    title: `On ${products[instance]}, setup details that are not JSON are refused and setup cannot be finished`,
    proves: ["automation.webhook-setup/invalid-input"],
    checkpoints: [
      {
        id: "refused",
        behavior: "automation.webhook-setup/invalid-input",
        caption:
          "Setup details that are not JSON say Enter valid JSON, and Finish setup stays disabled",
      },
    ],
  }) as const satisfies Journey;

export const invalid = { selfHost: invalidOn("self-host"), cloud: invalidOn("cloud") };

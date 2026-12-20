import type { Journey } from "../contracts/journey.ts";

export const subscribe = {
  id: "webhooks.subscribe",
  feature: "automation.webhooks",
  surface: "local-web",
  title: "Saving a webhook configuration subscribes at the service and keeps the configuration",
  instance: "local",
  provider: "github",
  proves: ["automation.webhooks/list-subscriptions", "automation.webhooks/configure"],
  checkpoints: [
    {
      id: "none",
      behavior: "automation.webhooks/list-subscriptions",
      caption: "Before any configuration, Webhooks says there are no subscriptions",
    },
    {
      id: "listed",
      behavior: "automation.webhooks/list-subscriptions",
      caption: "After saving, the subscription the app registered is listed",
    },
    {
      id: "reloaded",
      behavior: "automation.webhooks/configure",
      caption: "After a reload, the saved configuration is shown",
    },
  ],
} as const satisfies Journey;

export const invalid = {
  id: "webhooks.invalid-configuration",
  feature: "automation.webhooks",
  surface: "local-web",
  title: "A webhook configuration that is not a JSON object is refused and the previous one kept",
  instance: "local",
  provider: "github",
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
      caption: "After a reload, the previous configuration is still there",
    },
  ],
} as const satisfies Journey;

export const delivery = {
  id: "webhooks.delivery",
  feature: "automation.webhooks",
  surface: "local-web",
  title: "An event the service sends to the subscription reaches the app",
  instance: "local",
  provider: "github",
  proves: ["automation.webhooks/deliveries-reach-app"],
  checkpoints: [
    {
      id: "delivered",
      behavior: "automation.webhooks/deliveries-reach-app",
      caption: "The app's tool lists the issue the service told it about",
    },
  ],
} as const satisfies Journey;

export const retry = {
  id: "webhooks.retry",
  feature: "automation.webhooks",
  surface: "local-web",
  title: "Retry webhook registers a failed subscription again, and it becomes active",
  instance: "local",
  provider: "github",
  proves: ["automation.webhooks/retry"],
  checkpoints: [
    {
      id: "failed",
      behavior: "automation.webhooks/retry",
      caption: "Registration failed while the repository did not exist at the service",
    },
    {
      id: "active",
      behavior: "automation.webhooks/retry",
      caption: "After the repository exists, Retry webhook makes the subscription active",
    },
  ],
} as const satisfies Journey;

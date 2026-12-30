import { onBoth } from "./hosted-pair.ts";

export const oauthSignIn = onBoth({
  prefix: "hosted-oauth",
  name: "sign-in",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, connecting with the person's own OAuth client signs in at the service and returns connected`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.connect-oauth/sign-in-at-service"],
  checkpoints: [
    {
      id: "connected",
      behavior: "accounts.connect-oauth/sign-in-at-service",
      caption: "Approving at the service returns to Executor with the account linked to the app",
    },
  ],
});

export const webhookDelivery = onBoth({
  prefix: "hosted-webhooks",
  name: "delivery",
  feature: "automation.webhooks",
  title: (product) =>
    `On ${product}, an event the service sends to the subscription reaches the app`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["automation.webhooks/deliveries-reach-app"],
  checkpoints: [
    {
      id: "delivered",
      behavior: "automation.webhooks/deliveries-reach-app",
      caption: "The app's tool lists the issue the service told it about",
    },
  ],
});

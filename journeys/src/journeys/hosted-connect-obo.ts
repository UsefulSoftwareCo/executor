import { onBoth } from "./hosted-pair.ts";

export const member = onBoth({
  prefix: "hosted-connect-obo",
  name: "member",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, after an administrator registers a service's OAuth client once, a member connects an account on behalf of their own connected account by choosing only that account`,
  selfHostBuildsApps: true,
  extra: { provider: "okta" },
  proves: [
    "accounts.connect-oauth/on-behalf-of-saved-client",
    "accounts.connect-oauth/on-behalf-of-account",
  ],
  checkpoints: [
    {
      id: "subject-only",
      behavior: "accounts.connect-oauth/on-behalf-of-saved-client",
      caption:
        "With the client an administrator registered, the member's form asks only which connected account to act on behalf of",
    },
    {
      id: "connected",
      behavior: "accounts.connect-oauth/on-behalf-of-account",
      caption:
        "Choosing the member's own connected account connects the exchanged account and links it to the app, with no sign-in page",
    },
    {
      id: "tool-ran",
      behavior: "accounts.connect-oauth/on-behalf-of-account",
      caption: "The app's tool runs for the member with the exchanged account",
    },
  ],
});

export const rejected = onBoth({
  prefix: "hosted-connect-obo",
  name: "rejected",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, when the service refuses to exchange the chosen account's token for another client, the form says so and adds no account`,
  selfHostBuildsApps: true,
  extra: { provider: "okta" },
  proves: ["accounts.connect-oauth/on-behalf-of-rejected"],
  checkpoints: [
    {
      id: "refused",
      behavior: "accounts.connect-oauth/on-behalf-of-rejected",
      caption: "The form shows the service's refusal instead of connecting",
    },
    {
      id: "no-account",
      behavior: "accounts.connect-oauth/on-behalf-of-rejected",
      caption:
        "The app still has no account for the refusing service, and the chosen account stays connected",
    },
  ],
});

export const appAccount = onBoth({
  prefix: "hosted-connect-obo",
  name: "app-account",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, an app that uses one account for everyone and connects only by exchanging another account's token explains why it offers no form`,
  selfHostBuildsApps: true,
  extra: { provider: "okta" },
  proves: ["accounts.connect-oauth/on-behalf-of-app-account"],
  checkpoints: [
    {
      id: "explained",
      behavior: "accounts.connect-oauth/on-behalf-of-app-account",
      caption:
        "The connect dialog explains that exchanging another account's token works only for accounts each person links for themselves",
    },
    {
      id: "none-added",
      behavior: "accounts.connect-oauth/on-behalf-of-app-account",
      caption: "Closing the dialog leaves the app with no account for everyone",
    },
  ],
});

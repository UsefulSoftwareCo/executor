import { onBoth } from "./hosted-pair.ts";

export const details = onBoth({
  prefix: "hosted-connect-oauth",
  name: "details",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, a service that needs your own OAuth client asks for it and shows the redirect URL to register`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.connect-oauth/oauth-client-details"],
  checkpoints: [
    {
      id: "client-form",
      behavior: "accounts.connect-oauth/oauth-client-details",
      caption: "The form asks for the OAuth client and shows the redirect URL to register",
    },
  ],
});

export const chooseSavedClient = onBoth({
  prefix: "hosted-connect-oauth",
  name: "two-clients",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, with two registered OAuth clients, connecting a new account waits for a client to be chosen and signs in with that one`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.connect-oauth/choose-saved-client"],
  checkpoints: [
    {
      id: "choose-client",
      behavior: "accounts.connect-oauth/choose-saved-client",
      caption: "The form asks which registered OAuth client to use, and Connect waits for a choice",
    },
    {
      id: "connected",
      behavior: "accounts.connect-oauth/choose-saved-client",
      caption: "Approving the sign-in for the chosen client connects the account",
    },
  ],
});

export const cancelled = onBoth({
  prefix: "hosted-connect-oauth",
  name: "cancelled",
  feature: "accounts.connect-oauth",
  title: (product) => `On ${product}, declining at the service connects no account`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.connect-oauth/cancelled-at-service"],
  checkpoints: [
    {
      id: "declined",
      behavior: "accounts.connect-oauth/cancelled-at-service",
      caption: "Coming back from declining says no account was connected and to try again",
    },
    {
      id: "no-account",
      behavior: "accounts.connect-oauth/cancelled-at-service",
      caption: "The app's Accounts tab still asks for an account",
    },
  ],
});

export const ended = onBoth({
  prefix: "hosted-connect-oauth",
  name: "ended",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, returning from a sign-in that has already finished says it has ended`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.connect-oauth/ended-sign-in"],
  checkpoints: [
    {
      id: "ended",
      behavior: "accounts.connect-oauth/ended-sign-in",
      caption: "Coming back from the service for a finished sign-in says it has ended",
    },
    {
      id: "one-account",
      behavior: "accounts.connect-oauth/ended-sign-in",
      caption: "The app's Accounts tab still shows only the account connected the first time",
    },
  ],
});

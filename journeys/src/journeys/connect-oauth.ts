import type { Journey } from "../contracts/journey.ts";

export const signIn = {
  id: "connect-oauth.sign-in",
  feature: "accounts.connect-oauth",
  surface: "local-web",
  title:
    "With the person's own OAuth client, connecting signs in at the service and returns connected",
  instance: "local",
  provider: "github",
  proves: [
    "accounts.connect-oauth/oauth-client-details",
    "accounts.connect-oauth/sign-in-at-service",
  ],
  checkpoints: [
    {
      id: "client-form",
      behavior: "accounts.connect-oauth/oauth-client-details",
      caption: "The form asks for the OAuth client and shows the redirect URL to register",
    },
    {
      id: "connected",
      behavior: "accounts.connect-oauth/sign-in-at-service",
      caption: "Approving at the service returns to Executor with the account linked to the app",
    },
  ],
} as const satisfies Journey;

export const chooseSavedClient = {
  id: "connect-oauth.two-clients",
  feature: "accounts.connect-oauth",
  surface: "local-web",
  title:
    "With two saved OAuth clients, connecting a new account waits for a client to be chosen and signs in with that one",
  instance: "local",
  provider: "github",
  proves: ["accounts.connect-oauth/choose-saved-client"],
  checkpoints: [
    {
      id: "choose-client",
      behavior: "accounts.connect-oauth/choose-saved-client",
      caption: "The form asks which saved OAuth client to use, and Connect waits for a choice",
    },
    {
      id: "connected",
      behavior: "accounts.connect-oauth/choose-saved-client",
      caption: "Approving the sign-in for the chosen client connects the account",
    },
  ],
} as const satisfies Journey;

export const ended = {
  id: "connect-oauth.ended",
  feature: "accounts.connect-oauth",
  surface: "local-web",
  title: "Returning from a sign-in that has already ended says so and adds no account",
  instance: "local",
  provider: "github",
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
      caption: "Accounts still lists only the account connected the first time",
    },
  ],
} as const satisfies Journey;

export const cancelled = {
  id: "connect-oauth.cancelled",
  feature: "accounts.connect-oauth",
  surface: "local-web",
  title: "Declining at the service says no account was connected, and adds none",
  instance: "local",
  provider: "github",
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
      caption: "The app still has no account",
    },
  ],
} as const satisfies Journey;

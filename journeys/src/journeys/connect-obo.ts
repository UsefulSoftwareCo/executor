import type { Journey } from "../contracts/journey.ts";

export const accountChain = {
  id: "connect-obo.account-chain",
  feature: "accounts.connect-oauth",
  surface: "local-web",
  title:
    "Connecting an account on behalf of another connected account exchanges credentials without leaving Executor",
  instance: "local",
  proves: [
    "accounts.connect-oauth/on-behalf-of-account",
    "accounts.connect-oauth/on-behalf-of-saved-client",
  ],
  checkpoints: [
    {
      id: "empty-subject",
      behavior: "accounts.connect-oauth/on-behalf-of-account",
      caption:
        "Before a subject account is connected, the form says to connect another account first",
    },
    {
      id: "connected",
      behavior: "accounts.connect-oauth/on-behalf-of-account",
      caption:
        "After choosing the connected subject account, the exchanged account connects and links to the app",
    },
    {
      id: "saved-client",
      behavior: "accounts.connect-oauth/on-behalf-of-saved-client",
      caption:
        "Connecting again offers the saved client, so the form asks only for the subject account",
    },
    {
      id: "connected-again",
      behavior: "accounts.connect-oauth/on-behalf-of-saved-client",
      caption: "A second exchanged account connects without entering the client's details",
    },
  ],
} as const satisfies Journey;

export const rejected = {
  id: "connect-obo.rejected",
  feature: "accounts.connect-oauth",
  surface: "local-web",
  title:
    "When the token exchange service refuses the chosen account's token, the form says so and adds none",
  instance: "local",
  proves: ["accounts.connect-oauth/on-behalf-of-rejected"],
  checkpoints: [
    {
      id: "refused",
      behavior: "accounts.connect-oauth/on-behalf-of-rejected",
      caption: "The form displays the token exchange refusal instead of connecting",
    },
    {
      id: "no-account",
      behavior: "accounts.connect-oauth/on-behalf-of-rejected",
      caption:
        "The app still has no account for the refusing service, and the chosen account stays connected",
    },
  ],
} as const satisfies Journey;

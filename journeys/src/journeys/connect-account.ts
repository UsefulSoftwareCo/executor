import type { Journey } from "../contracts/journey.ts";

export const connect = {
  id: "connect-account.connect",
  feature: "accounts.connect-account",
  surface: "local-web",
  title: "Connect an account by filling the fields the app asks for",
  instance: "local",
  proves: [
    "accounts.connect-account/setup-guide",
    "accounts.connect-account/validate-credentials",
    "accounts.connect-account/connect-with-fields",
  ],
  checkpoints: [
    {
      id: "guide",
      behavior: "accounts.connect-account/setup-guide",
      caption: "The form shows the app's own setup guide",
    },
    {
      id: "valid",
      behavior: "accounts.connect-account/validate-credentials",
      caption: "The form says the credentials are valid",
    },
    {
      id: "connected",
      behavior: "accounts.connect-account/connect-with-fields",
      caption: "The account is connected",
    },
    {
      id: "tools-load",
      behavior: "accounts.connect-account/connect-with-fields",
      caption: "The app's tools load with the new account",
    },
  ],
} as const satisfies Journey;

export const rejected = {
  id: "connect-account.rejected",
  feature: "accounts.connect-account",
  surface: "local-web",
  title: "Credentials the service rejects are reported and nothing is saved",
  instance: "local",
  proves: ["accounts.connect-account/rejected-credentials"],
  checkpoints: [
    {
      id: "rejected",
      behavior: "accounts.connect-account/rejected-credentials",
      caption: "The form says the service rejected the credentials",
    },
  ],
} as const satisfies Journey;

export const name = {
  id: "connect-account.name",
  feature: "accounts.connect-account",
  surface: "local-web",
  title: "Name an account after connecting it",
  instance: "local",
  proves: ["accounts.connect-account/name-account"],
  checkpoints: [
    {
      id: "naming",
      behavior: "accounts.connect-account/name-account",
      caption: "Name this account takes a label",
    },
  ],
} as const satisfies Journey;

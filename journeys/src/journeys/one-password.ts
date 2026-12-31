import type { Journey } from "../contracts/journey.ts";

export const choose = {
  id: "one-password.choose",
  feature: "accounts.one-password",
  surface: "local-web",
  title: "Choose an account's key from 1Password instead of pasting it",
  instance: "local",
  onePassword: "stand-in",
  proves: ["accounts.one-password/choose-an-item"],
  checkpoints: [
    {
      id: "offered",
      behavior: "accounts.one-password/choose-an-item",
      caption: "Use 1Password is below the secret field",
    },
    {
      id: "items",
      behavior: "accounts.one-password/choose-an-item",
      caption: "The person's items, by name and vault",
    },
    {
      id: "chosen",
      behavior: "accounts.one-password/choose-an-item",
      caption: "The chosen item and field",
    },
    {
      id: "connected",
      behavior: "accounts.one-password/choose-an-item",
      caption: "The account works with the value 1Password has",
    },
  ],
} as const satisfies Journey;

export const service = {
  id: "one-password.service",
  feature: "accounts.one-password",
  surface: "local-web",
  title: "Add a 1Password service account and choose one of its items",
  instance: "local",
  onePassword: "stand-in",
  proves: ["accounts.one-password/add-a-service-account"],
  checkpoints: [
    {
      id: "refused",
      behavior: "accounts.one-password/add-a-service-account",
      caption: "A token 1Password does not accept is not saved",
    },
    {
      id: "added",
      behavior: "accounts.one-password/add-a-service-account",
      caption: "The service account's items",
    },
  ],
} as const satisfies Journey;

export const pairFirst = {
  id: "one-password.pair-first",
  feature: "accounts.one-password",
  surface: "local-web",
  title: "A browser paired with the API key is told how to use 1Password",
  instance: "local",
  onePassword: "stand-in",
  proves: ["accounts.one-password/pair-first"],
  checkpoints: [
    {
      id: "told",
      behavior: "accounts.one-password/pair-first",
      caption: "How to pair this browser for 1Password",
    },
  ],
} as const satisfies Journey;

export const setUpFirst = {
  id: "one-password.set-up-first",
  feature: "accounts.one-password",
  surface: "local-web",
  title: "Without 1Password's command line, the form says how to set it up",
  instance: "local",
  onePassword: "stand-in",
  proves: ["accounts.one-password/set-up-first"],
  checkpoints: [
    {
      id: "told",
      behavior: "accounts.one-password/set-up-first",
      caption: "What to install and which switch to turn on",
    },
    {
      id: "ready",
      behavior: "accounts.one-password/set-up-first",
      caption: "The person's items after Check again",
    },
  ],
} as const satisfies Journey;

export const marked = {
  id: "one-password.marked",
  feature: "accounts.one-password",
  surface: "local-web",
  title: "See which account's key is in 1Password",
  instance: "local",
  onePassword: "stand-in",
  proves: ["accounts.one-password/says-where-the-key-is"],
  checkpoints: [
    {
      id: "in-the-app",
      behavior: "accounts.one-password/says-where-the-key-is",
      caption: "The app's accounts, one of them from 1Password",
    },
    {
      id: "in-update",
      behavior: "accounts.one-password/says-where-the-key-is",
      caption: "Update credentials says where the key comes from",
    },
    {
      id: "in-accounts",
      behavior: "accounts.one-password/says-where-the-key-is",
      caption: "The same account in the list of all accounts",
    },
  ],
} as const satisfies Journey;

export const notRead = {
  id: "one-password.not-read",
  feature: "accounts.one-password",
  surface: "local-web",
  title: "See that 1Password was locked, and try again after unlocking it",
  instance: "local",
  onePassword: "stand-in",
  proves: ["accounts.one-password/says-it-was-not-read"],
  checkpoints: [
    {
      id: "locked",
      behavior: "accounts.one-password/says-it-was-not-read",
      caption: "The account says that its key was not read, why, and what to do",
    },
    {
      id: "working",
      behavior: "accounts.one-password/says-it-was-not-read",
      caption: "Working again after Try again",
    },
  ],
} as const satisfies Journey;

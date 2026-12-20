import type { Journey } from "../contracts/journey.ts";

export const search = {
  id: "browse-accounts.search",
  feature: "accounts.browse-accounts",
  surface: "local-web",
  title: "Searching accounts with no match says so, and clearing restores the list",
  instance: "local",
  proves: ["accounts.browse-accounts/search"],
  checkpoints: [
    {
      id: "no-match",
      behavior: "accounts.browse-accounts/search",
      caption: "A search that matches no account says so",
    },
  ],
} as const satisfies Journey;

export const list = {
  id: "browse-accounts.list",
  feature: "accounts.browse-accounts",
  surface: "local-web",
  title: "Accounts lists an account connected from an app, with that app",
  instance: "local",
  proves: ["accounts.browse-accounts/list"],
  checkpoints: [
    {
      id: "listed",
      behavior: "accounts.browse-accounts/list",
      caption: "The new account is listed with the app that uses it and its status",
    },
  ],
} as const satisfies Journey;

import type { Journey } from "../contracts/journey.ts";

export const rename = {
  id: "manage-account.rename",
  feature: "accounts.manage-account",
  surface: "local-web",
  title: "Rename a saved account",
  instance: "local",
  proves: ["accounts.manage-account/rename"],
  checkpoints: [
    {
      id: "renamed",
      behavior: "accounts.manage-account/rename",
      caption: "Editing the account again shows the new name",
    },
  ],
} as const satisfies Journey;

export const disconnectUnused = {
  id: "manage-account.disconnect-unused",
  feature: "accounts.manage-account",
  surface: "local-web",
  title: "Disconnecting an account no app uses says so",
  instance: "local",
  proves: ["accounts.manage-account/disconnect-unused"],
  checkpoints: [
    {
      id: "unused",
      behavior: "accounts.manage-account/disconnect-unused",
      caption: "Disconnect says no apps use this account",
    },
  ],
} as const satisfies Journey;

export const health = {
  id: "manage-account.health",
  feature: "accounts.manage-account",
  surface: "local-web",
  title: "Checking an account reports whether it works",
  instance: "local",
  proves: ["accounts.manage-account/check-health"],
  checkpoints: [
    {
      id: "checked",
      behavior: "accounts.manage-account/check-health",
      caption: "Checking the account reports Working",
    },
  ],
} as const satisfies Journey;

import type { Journey } from "../contracts/journey.ts";

export const unlink = {
  id: "app-accounts.unlink",
  feature: "accounts.app-accounts",
  surface: "local-web",
  title: "Unlink an account from an app and keep the saved account",
  instance: "local",
  proves: ["accounts.app-accounts/unlink"],
  checkpoints: [
    {
      id: "unlinked",
      behavior: "accounts.app-accounts/unlink",
      caption: "Unlinking says the account stays saved and no app uses it now",
    },
  ],
} as const satisfies Journey;

export const reconnect = {
  id: "app-accounts.reconnect",
  feature: "accounts.app-accounts",
  surface: "local-web",
  title:
    "Vault's Accounts tab shows a linked account the service stopped accepting as refused, and reconnecting it from the account's menu makes it work again",
  instance: "local",
  provider: "github",
  providerTokens: "issued-only",
  proves: [
    "accounts.app-accounts/refused-account",
    "accounts.app-accounts/reconnect-refused-account",
  ],
  checkpoints: [
    {
      id: "refused",
      behavior: "accounts.app-accounts/refused-account",
      caption:
        "After the service revokes the grant and a check runs, the linked account shows its credentials are not working",
    },
    {
      id: "restored",
      behavior: "accounts.app-accounts/reconnect-refused-account",
      caption: "After reconnecting at the service, the linked account works again",
    },
  ],
} as const satisfies Journey;

export const updateCredentials = {
  id: "app-accounts.update-credentials",
  feature: "accounts.app-accounts",
  surface: "local-web",
  title: "Update credentials on a linked account starts from its saved URL and an empty secret",
  instance: "local",
  proves: ["accounts.app-accounts/update-credentials-keeps-plain-fields"],
  checkpoints: [
    {
      id: "prefilled",
      behavior: "accounts.app-accounts/update-credentials-keeps-plain-fields",
      caption: "The form shows the saved deployment URL and leaves the deploy key empty",
    },
  ],
} as const satisfies Journey;

import type { Journey } from "../contracts/journey.ts";

export const reconnect = {
  id: "hosted-app-accounts.reconnect-cloud",
  feature: "accounts.app-accounts",
  surface: "cloud-web",
  instance: "cloud",
  person: "signed-in",
  provider: "github",
  providerTokens: "issued-only",
  title:
    "On Cloud, Vault's Accounts tab shows a linked account the service stopped accepting as refused, and reconnecting it from the account's menu makes it work again",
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

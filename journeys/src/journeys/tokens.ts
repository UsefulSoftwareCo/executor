import type { Journey } from "../contracts/journey.ts";

export const manageSelfHost = {
  id: "tokens.manage-self-host",
  feature: "profile.tokens",
  surface: "self-host-web",
  title:
    "On self-host, a new token is shown once, works in its organization, and stops working when revoked",
  instance: "self-host",
  person: "signed-in",
  proves: ["profile.tokens/create-token", "profile.tokens/revoke-token"],
  checkpoints: [
    {
      id: "shown",
      behavior: "profile.tokens/create-token",
      caption: "Create token shows the new token once under Save your token",
    },
    {
      id: "listed",
      behavior: "profile.tokens/create-token",
      caption: "The token is listed under Your tokens",
    },
    {
      id: "revoked",
      behavior: "profile.tokens/revoke-token",
      caption: "Revoking the token marks it revoked",
    },
  ],
} as const satisfies Journey;

export const pastExpirySelfHost = {
  id: "tokens.expiry-self-host",
  feature: "profile.tokens",
  surface: "self-host-web",
  title: "On self-host, a token that would expire in the past is refused",
  instance: "self-host",
  person: "signed-in",
  proves: ["profile.tokens/invalid-expiry-refused"],
  checkpoints: [
    {
      id: "refused",
      behavior: "profile.tokens/invalid-expiry-refused",
      caption: "An expiry in the past is refused with a message to choose a future one",
    },
    {
      id: "unchanged",
      behavior: "profile.tokens/invalid-expiry-refused",
      caption: "No token was created",
    },
  ],
} as const satisfies Journey;

export const oldAddressSelfHost = {
  id: "tokens.old-url-self-host",
  feature: "profile.tokens",
  surface: "self-host-web",
  title: "On self-host, an organization's former API keys address opens Tokens",
  instance: "self-host",
  person: "signed-in",
  proves: ["profile.tokens/old-address-redirects"],
  checkpoints: [
    {
      id: "tokens",
      behavior: "profile.tokens/old-address-redirects",
      caption: "The api-keys address opens the Tokens page for that organization",
    },
  ],
} as const satisfies Journey;

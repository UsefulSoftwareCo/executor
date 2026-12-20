import { onBoth } from "./hosted-pair.ts";

export const register = onBoth({
  prefix: "hosted-oauth-clients",
  name: "register",
  feature: "accounts.oauth-clients",
  title: (product) =>
    `On ${product}, registering an OAuth client for an app's service lists it, and connecting an account for that app offers it`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.oauth-clients/register"],
  checkpoints: [
    {
      id: "registered",
      behavior: "accounts.oauth-clients/register",
      caption: "Registering a client for Vault's service lists it in the OAuth clients dialog",
    },
    {
      id: "offered",
      behavior: "accounts.oauth-clients/register",
      caption: "Connecting a Vault account offers the registered client",
    },
  ],
});

export const whoCanUse = onBoth({
  prefix: "hosted-oauth-clients",
  name: "who-can-use",
  feature: "accounts.oauth-clients",
  title: (product) =>
    `On ${product}, a member is not offered an OAuth client registered for Only me, and is offered it once it is for everyone`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.oauth-clients/who-can-use"],
  checkpoints: [
    {
      id: "not-offered",
      behavior: "accounts.oauth-clients/who-can-use",
      caption:
        "A member connecting a Vault account is asked for client details, not offered the owner's Only me client",
    },
    {
      id: "offered",
      behavior: "accounts.oauth-clients/who-can-use",
      caption: "Once the client is for Everyone in the organization, the member is offered it",
    },
  ],
});

export const edit = onBoth({
  prefix: "hosted-oauth-clients",
  name: "edit",
  feature: "accounts.oauth-clients",
  title: (product) =>
    `On ${product}, editing an OAuth client's details leaves the account already connected with it working`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.oauth-clients/edit-applies-to-new-connections"],
  checkpoints: [
    {
      id: "edited",
      behavior: "accounts.oauth-clients/edit-applies-to-new-connections",
      caption: "Saving new client details lists the client with them",
    },
    {
      id: "still-connected",
      behavior: "accounts.oauth-clients/edit-applies-to-new-connections",
      caption: "The account connected before the edit is still linked to the app",
    },
  ],
});

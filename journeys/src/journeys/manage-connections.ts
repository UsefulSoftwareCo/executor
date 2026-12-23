import type { Journey } from "../contracts/journey.ts";

export const create = {
  id: "manage-connections.create",
  feature: "connections.manage-connections",
  surface: "local-web",
  title: "A new connection reaches only the app and tools chosen for it",
  instance: "local",
  proves: [
    "connections.manage-connections/create-connection",
    "connections.manage-connections/choose-tools",
  ],
  checkpoints: [
    {
      id: "chosen",
      behavior: "connections.manage-connections/choose-tools",
      caption: "Specific tools lists the app's tools to pick from",
    },
    {
      id: "created",
      behavior: "connections.manage-connections/create-connection",
      caption: "The new connection can use only the chosen app",
    },
  ],
} as const satisfies Journey;

export const revoke = {
  id: "manage-connections.revoke",
  feature: "connections.manage-connections",
  surface: "local-web",
  title: "Revoking a connection removes it",
  instance: "local",
  proves: ["connections.manage-connections/revoke-connection"],
  checkpoints: [
    {
      id: "revoked",
      behavior: "connections.manage-connections/revoke-connection",
      caption: "The revoked connection is no longer listed",
      unordered: {
        items: "listitem: ",
        because:
          "Full access lists apps in id order, and Local mints app ids at random, so two apps swap places between runs",
      },
    },
  ],
} as const satisfies Journey;

export const notDeployed = {
  id: "manage-connections.not-deployed",
  feature: "connections.manage-connections",
  surface: "local-web",
  title: "An app with no version cannot have individual tools chosen",
  instance: "local",
  proves: ["connections.manage-connections/app-not-deployed"],
  checkpoints: [
    {
      id: "deploy-first",
      behavior: "connections.manage-connections/app-not-deployed",
      caption: "Specific tools for an undeployed app says to deploy it first",
    },
  ],
} as const satisfies Journey;

export const sharedAccount = {
  id: "manage-connections.shared-account",
  feature: "connections.manage-connections",
  surface: "local-web",
  title: "An app that only accepts personal accounts runs on its shared account",
  instance: "local",
  proves: ["connections.manage-connections/run-on-shared-account"],
  checkpoints: [
    {
      id: "chosen",
      behavior: "connections.manage-connections/run-on-shared-account",
      caption: "Turning the app on runs it on its shared account",
    },
  ],
} as const satisfies Journey;

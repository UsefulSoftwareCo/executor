import { onBoth } from "./hosted-pair.ts";

export const create = onBoth({
  prefix: "hosted-manage-connections",
  name: "create",
  feature: "connections.manage-connections",
  title: (product) =>
    `On ${product}, New connection with one selected app creates a connection to it`,
  proves: ["connections.manage-connections/create-connection"],
  checkpoints: [
    {
      id: "created",
      behavior: "connections.manage-connections/create-connection",
      caption: "The connection names the one app it reaches",
    },
  ],
});

export const revoke = onBoth({
  prefix: "hosted-manage-connections",
  name: "revoke",
  feature: "connections.manage-connections",
  title: (product) => `On ${product}, revoking a connection removes it`,
  proves: ["connections.manage-connections/revoke-connection"],
  checkpoints: [
    {
      id: "revoked",
      behavior: "connections.manage-connections/revoke-connection",
      caption: "The revoked connection is gone from Connections",
    },
  ],
});

export const undeployed = onBoth({
  prefix: "hosted-manage-connections",
  name: "undeployed",
  feature: "connections.manage-connections",
  title: (product) => `On ${product}, an app with no version cannot have individual tools chosen`,
  proves: ["connections.manage-connections/app-not-deployed"],
  checkpoints: [
    {
      id: "deploy-first",
      behavior: "connections.manage-connections/app-not-deployed",
      caption: "Specific tools says to deploy the app first and the connection cannot be saved",
    },
  ],
});

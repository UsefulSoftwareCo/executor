import { onBoth } from "./hosted-pair.ts";
import type { Journey } from "../contracts/journey.ts";

export const connectCloud = {
  id: "hosted-authorize-client.connect-cloud",
  feature: "connections.authorize-client",
  surface: "cloud-web",
  title:
    "On Cloud, an MCP client signed in with All apps in the chosen organization reaches its apps",
  instance: "cloud",
  person: "signed-in",
  client: "oauth",
  proves: [
    "connections.authorize-client/allow-all-apps",
    "connections.authorize-client/choose-organization",
  ],
  checkpoints: [
    {
      id: "organizations",
      behavior: "connections.authorize-client/choose-organization",
      caption: "The organization is chosen from the ones the person belongs to",
      unordered: {
        items: "option ",
        because:
          "the person's organizations are listed in id order, and Cloud mints organization ids at random",
      },
    },
    {
      id: "consent",
      behavior: "connections.authorize-client/allow-all-apps",
      caption: "With the team chosen, the sign-in offers All apps",
    },
  ],
} as const satisfies Journey;

export const cancelCloud = {
  id: "hosted-authorize-client.cancel-cloud",
  feature: "connections.authorize-client",
  surface: "cloud-web",
  title: "On Cloud, Cancel on the client's sign-in leaves the client unauthorized",
  instance: "cloud",
  person: "signed-in",
  client: "oauth",
  proves: ["connections.authorize-client/cancel"],
  checkpoints: [
    {
      id: "consent",
      behavior: "connections.authorize-client/cancel",
      caption: "The client's sign-in offers Cancel",
    },
  ],
} as const satisfies Journey;

export const cancelSelfHost = {
  ...cancelCloud,
  id: "hosted-authorize-client.cancel-self-host",
  surface: "self-host-web",
  title: "On self-host, Cancel on the client's sign-in leaves the client unauthorized",
  instance: "self-host",
} as const satisfies Journey;

const throughConnectionPair = onBoth({
  prefix: "hosted-authorize-client",
  name: "connection",
  feature: "connections.authorize-client",
  title: (product) =>
    `On ${product}, a client signed in at a connection's URL finds only the tools that connection grants`,
  selfHostBuildsApps: true,
  proves: ["connections.authorize-client/use-a-connection"],
  checkpoints: [
    {
      id: "consent",
      behavior: "connections.authorize-client/use-a-connection",
      caption: "Signing in at the connection's URL asks for access through that connection",
    },
  ],
});
export const throughConnection = {
  selfHost: { ...throughConnectionPair.selfHost, client: "oauth" },
  cloud: { ...throughConnectionPair.cloud, client: "oauth" },
} as const;

const approvalsPair = onBoth({
  prefix: "hosted-authorize-client",
  name: "approvals",
  feature: "connections.authorize-client",
  title: (product) =>
    `On ${product}, choosing In your browser for approvals sends the client's approval requests to an Executor page`,
  selfHostBuildsApps: true,
  proves: ["connections.authorize-client/approval-choice"],
  checkpoints: [
    {
      id: "chosen",
      behavior: "connections.authorize-client/approval-choice",
      caption: "The sign-in offers where approvals are answered, with In your browser chosen",
    },
    {
      id: "review",
      behavior: "connections.authorize-client/approval-choice",
      caption: "A call needing approval opens Executor's review page in the browser",
    },
  ],
});
export const approvals = {
  selfHost: { ...approvalsPair.selfHost, client: "oauth" },
  cloud: { ...approvalsPair.cloud, client: "oauth" },
} as const;

const failedRequestPair = onBoth({
  prefix: "hosted-authorize-client",
  name: "failed",
  feature: "connections.authorize-client",
  title: (product) =>
    `On ${product}, a sign-in request Executor cannot load says to start again from the MCP client and adds no connection`,
  proves: ["connections.authorize-client/failed-request"],
  checkpoints: [
    {
      id: "failed",
      behavior: "connections.authorize-client/failed-request",
      caption: "A request for a client Executor never registered says so and to start again",
    },
  ],
});
export const failedRequest = {
  selfHost: { ...failedRequestPair.selfHost, client: "oauth" },
  cloud: { ...failedRequestPair.cloud, client: "oauth" },
} as const;

export const revokeAgentSelfHost = {
  id: "hosted-authorize-client.revoke-self-host",
  feature: "connections.manage-connections",
  surface: "self-host-web",
  title:
    "On self-host, Revoke agent under Connected agents signs the client out, and its next request is refused",
  instance: "self-host",
  person: "signed-in",
  client: "oauth",
  proves: ["connections.manage-connections/revoke-agent"],
  checkpoints: [
    {
      id: "connected",
      behavior: "connections.manage-connections/revoke-agent",
      caption: "The signed-in client is listed under Connected agents",
    },
    {
      id: "revoked",
      behavior: "connections.manage-connections/revoke-agent",
      caption: "After Revoke agent, no agent is connected",
    },
  ],
} as const satisfies Journey;

const renamePair = onBoth({
  prefix: "hosted-authorize-client",
  name: "rename",
  feature: "connections.manage-connections",
  title: (product) =>
    `On ${product}, rename an agent, check both names before revoking, and restore its original name without losing access`,
  proves: ["connections.manage-connections/rename-agent"],
  checkpoints: [
    {
      id: "rename",
      behavior: "connections.manage-connections/rename-agent",
      caption: "Rename identifies the connected program and accepts a display name",
    },
    {
      id: "revoke",
      behavior: "connections.manage-connections/rename-agent",
      caption: "After a reload the revoke confirmation shows both the saved name and the program",
    },
    {
      id: "restored",
      behavior: "connections.manage-connections/rename-agent",
      caption: "After restoring and reloading, the program's name is used again",
    },
  ],
});
export const renameAgent = {
  selfHost: { ...renamePair.selfHost, client: "oauth" },
  cloud: { ...renamePair.cloud, client: "oauth" },
} as const;

import type { Journey } from "../contracts/journey.ts";

export const allApps = {
  id: "authorize-client.all-apps",
  feature: "connections.authorize-client",
  surface: "local-web",
  title: "An MCP client signed in with All apps reaches every app and is listed as a connection",
  instance: "local",
  client: "oauth",
  proves: ["connections.authorize-client/allow-all-apps"],
  checkpoints: [
    {
      id: "consent",
      behavior: "connections.authorize-client/allow-all-apps",
      caption: "The client's sign-in asks which apps it may use",
    },
    {
      id: "listed",
      behavior: "connections.authorize-client/allow-all-apps",
      caption: "The client uses the Full access connection, listed with every app",
      unordered: {
        items: "listitem: ",
        because: "a connection lists its apps in id order, and Local mints app ids at random",
      },
    },
  ],
} as const satisfies Journey;

export const throughConnection = {
  id: "authorize-client.connection",
  feature: "connections.authorize-client",
  surface: "local-web",
  title: "A client signed in at a connection's URL finds only the tools that connection grants",
  instance: "local",
  client: "oauth",
  proves: ["connections.authorize-client/use-a-connection"],
  checkpoints: [
    {
      id: "consent",
      behavior: "connections.authorize-client/use-a-connection",
      caption: "The sign-in says the client gets one of your connections",
    },
  ],
} as const satisfies Journey;

export const approvals = {
  id: "authorize-client.approvals",
  feature: "connections.authorize-client",
  surface: "local-web",
  title:
    "Choosing In your browser for approvals sends the client's approval requests to an Executor page",
  instance: "local",
  client: "oauth",
  proves: ["connections.authorize-client/approval-choice"],
  checkpoints: [
    {
      id: "chosen",
      behavior: "connections.authorize-client/approval-choice",
      caption: "Approvals are set to In your browser before connecting",
    },
    {
      id: "review",
      behavior: "connections.authorize-client/approval-choice",
      caption: "The client's call that needs approval opens for review in the browser",
    },
  ],
} as const satisfies Journey;

export const cancel = {
  id: "authorize-client.cancel",
  feature: "connections.authorize-client",
  surface: "local-web",
  title: "Cancel on a client's sign-in leaves the client unauthorized and adds no connection",
  instance: "local",
  client: "oauth",
  proves: ["connections.authorize-client/cancel"],
  checkpoints: [
    {
      id: "consent",
      behavior: "connections.authorize-client/cancel",
      caption: "The client's sign-in offers Cancel",
    },
    {
      id: "unchanged",
      behavior: "connections.authorize-client/cancel",
      caption: "Connections has no new connection after Cancel",
    },
  ],
} as const satisfies Journey;

export const failedRequest = {
  id: "authorize-client.failed-request",
  feature: "connections.authorize-client",
  surface: "local-web",
  title:
    "A client sign-in whose request cannot be loaded says so and to start again from the client",
  instance: "local",
  client: "oauth",
  proves: ["connections.authorize-client/failed-request"],
  checkpoints: [
    {
      id: "failed",
      behavior: "connections.authorize-client/failed-request",
      caption: "The sign-in page says the request cannot be loaded and to start again",
    },
    {
      id: "unchanged",
      behavior: "connections.authorize-client/failed-request",
      caption: "Connections has no new connection",
    },
  ],
} as const satisfies Journey;

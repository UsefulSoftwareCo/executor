import { Accounts, Provider } from "apps";

const upstreamHost = new URL(process.env.REMOTE_MCP_UPSTREAM ?? "http://127.0.0.1").host;

export const accounts = Accounts.declare({
  user: {
    tracker: Provider.oauth2({
      name: "Tracker",
      authorizationUrl: "https://tracker.example.test/authorize",
      tokenUrl: "https://tracker.example.test/token",
      hosts: [upstreamHost],
    }),
    calendar: Provider.apiKey({ name: "Calendar", label: "Calendar key", hosts: [upstreamHost] }),
  },
  app: {
    workspace: Provider.oauth2({
      name: "Workspace",
      authorizationUrl: "https://tracker.example.test/authorize",
      tokenUrl: "https://tracker.example.test/token",
      hosts: [upstreamHost],
    }),
    sharedKey: Provider.apiKey({ name: "Shared key", label: "Shared key", hosts: [upstreamHost] }),
  },
});

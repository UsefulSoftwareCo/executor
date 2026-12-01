import { Accounts, Provider } from "apps";

const upstreamHost = new URL(process.env.GRAPHQL_UPSTREAM ?? "http://127.0.0.1").host;

export const accounts = Accounts.declare({
  user: {
    tracker: Provider.oauth2({
      name: "Tracker",
      authorizationUrl: "https://tracker.example.test/authorize",
      tokenUrl: "https://tracker.example.test/token",
      hosts: [upstreamHost],
    }),
  },
});

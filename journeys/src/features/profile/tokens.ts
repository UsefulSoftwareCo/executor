import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.tokens",
  title: "Tokens",
  summary:
    "Create and revoke personal access tokens that act with your permissions in one organization, for clients that cannot sign in.",
  reaches: [
    ...hosted(
      ["Account menu", "Account settings", "Tokens", "Create token"],
      [route("/account/tokens"), http("*", "/api/auth/*")],
    ),
    ...hosted(["Connections", "Manage tokens"], [route("/account/tokens")]),
    reach("cloud-web", ["Open an organization's api-keys address"], [orgRoute("/api-keys")]),
    reach("self-host-web", ["Open an organization's api-keys address"], [orgRoute("/api-keys")]),
  ],
  behaviors: [
    {
      id: "create-token",
      outcome: "works",
      observed:
        "Create token with a name, an organization and an optional expiry shows the token once under Save your token.",
      proof:
        "The token is listed under Your tokens, and a request using it is accepted in that organization.",
    },
    {
      id: "revoke-token",
      outcome: "works",
      observed: "Revoke token removes a token.",
      proof: "Requests using the revoked token are refused.",
    },
    {
      id: "invalid-expiry-refused",
      outcome: "refuses",
      observed:
        "An expiry in the past is refused with a message to choose an expiry in the future.",
      proof: "No token is created.",
    },
    {
      id: "app-token-marked",
      outcome: "works",
      observed:
        "A token created automatically for the Executor app is marked In use by the Executor app.",
      proof: "The row is labelled as such in the token list.",
    },
    {
      id: "old-address-redirects",
      outcome: "works",
      observed: "The organization's former API keys address opens Tokens for that organization.",
      proof: "The address changes to the Tokens page.",
    },
  ],
};

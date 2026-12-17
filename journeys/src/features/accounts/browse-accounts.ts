import type { Feature } from "../../contracts/feature.ts";
import {
  hosted,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
  route,
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "accounts.browse-accounts",
  title: "Accounts",
  summary:
    "See your saved sign-ins, when each was added, which apps use it, and whether it still works.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Accounts"],
      [
        route("/accounts"),
        http("GET", "/dashboard/api/overview"),
        http("GET", "/dashboard/api/accounts/:account"),
        http("GET", "/dashboard/api/live/accounts/:account"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Accounts"],
      [
        orgRoute("/accounts"),
        orgApi("GET", "/inventory"),
        orgApi("GET", "/resources"),
        orgApi("GET", "/accounts/:account"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/accounts"),
        http("GET", "/v1/accounts/:account"),
        http("GET", "/v1/providers"),
        http("GET", "/v1/accounts/:account/provider"),
        http("GET", "/v1/account-health"),
        http("GET", "/v1/accounts/:account/health"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("GET", "/inventory"), orgApi("GET", "/accounts/:account")],
    ),
  ],
  behaviors: [
    {
      id: "list",
      outcome: "works",
      observed:
        "Accounts lists each account with when it was added, the apps that use it, and its status.",
      proof: "An account connected from an app appears here with that app listed.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "needs-sign-in",
      outcome: "works",
      observed:
        "When a saved sign-in expires and cannot renew, the account and each app that uses it show Needs sign-in.",
      proof:
        "After a successful check and then expiry, the mark beside the app reads Needs sign-in, matching the app's Accounts tab.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "search",
      outcome: "works",
      observed:
        "Searching narrows the list by label or provider, with No matching accounts when none match.",
      proof: "Clear search restores the full list.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "empty",
      outcome: "works",
      observed:
        "With no accounts, the page says No accounts yet and to open an app to connect an account.",
      proof: "Connecting an account from an app replaces the empty state.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "only-your-accounts",
      outcome: "refuses",
      observed: "On a hosted server, each member sees only their own personal accounts.",
      proof: "Another member's accounts never appear in the list.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "api-list",
      outcome: "works",
      observed:
        "Listing accounts through the API returns the saved accounts with their providers, without any credential values.",
      proof: "An account connected in the dashboard appears in the list.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

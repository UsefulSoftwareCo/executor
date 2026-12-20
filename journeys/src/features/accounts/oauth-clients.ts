import type { Feature } from "../../contracts/feature.ts";
import { hosted, hostedApi, http, orgApi, orgRoute, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "accounts.oauth-clients",
  title: "OAuth clients",
  summary:
    "Register the OAuth clients that accounts sign in with, and choose who in the organization may use each one.",
  reaches: [
    ...hosted(
      ["Sidebar", "Accounts", "OAuth clients", "Register OAuth client"],
      [orgRoute("/accounts"), orgApi("GET", "/oauth-clients"), orgApi("POST", "/oauth-clients")],
    ),
    ...hosted(
      ["Sidebar", "Accounts", "OAuth clients", "Edit OAuth client"],
      [orgApi("PATCH", "/oauth-clients/:client"), orgApi("DELETE", "/oauth-clients/:client")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/oauth-client-issuers"),
        http("GET", "/v1/oauth-clients"),
        http("GET", "/v1/oauth-clients/:client"),
        http("POST", "/v1/oauth-clients"),
        http("PATCH", "/v1/oauth-clients/:client"),
        http("DELETE", "/v1/oauth-clients/:client"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/oauth-clients"),
        orgApi("POST", "/oauth-clients"),
        orgApi("PATCH", "/oauth-clients/:client"),
        orgApi("DELETE", "/oauth-clients/:client"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "register",
      outcome: "works",
      observed:
        "Register OAuth client for a service saves its details and shows the redirect URL to add at the service.",
      proof: "Connecting an account for that service offers the client.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "who-can-use",
      outcome: "works",
      observed: "A client can be for Only me, selected groups, or Everyone in the organization.",
      proof: "Members outside the chosen audience are not offered the client.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "edit-applies-to-new-connections",
      outcome: "works",
      observed:
        "Editing a client changes new connections; accounts already connected keep the details they signed in with.",
      proof: "Existing accounts keep working after the edit.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "none-yet",
      outcome: "works",
      observed:
        "With no clients, the page says No OAuth clients yet and to add an app that signs in with OAuth.",
      proof: "Registering a client replaces the empty state.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "api-register",
      outcome: "works",
      observed: "The API registers, lists, updates and removes OAuth clients.",
      proof: "A client registered through the API is offered when an account signs in with OAuth.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "api-invalid-client-id",
      outcome: "refuses",
      observed:
        "Registering or editing an OAuth client with a NUL character in its client ID returns HTTP 400.",
      proof: "The client list and the saved client details stay unchanged.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

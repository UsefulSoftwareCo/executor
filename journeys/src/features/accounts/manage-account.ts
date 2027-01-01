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
  id: "accounts.manage-account",
  title: "Manage an account",
  summary: "Rename an account, check whether it still works, and disconnect it.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Accounts", "An account's actions"],
      [
        route("/accounts"),
        http("PATCH", "/dashboard/api/accounts/:account"),
        http("POST", "/dashboard/api/accounts/:account/health"),
        http("DELETE", "/dashboard/api/accounts/:account"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Accounts", "An account's actions"],
      [
        orgRoute("/accounts"),
        orgApi("PATCH", "/accounts/:account"),
        orgApi("POST", "/accounts/:account/health"),
        orgApi("DELETE", "/accounts/:account"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("PATCH", "/v1/accounts/:account"),
        http("DELETE", "/v1/accounts/:account"),
        http("POST", "/v1/accounts/:account/health"),
        http("GET", "/v1/accounts/:account/revocation"),
        http("GET", "/v1/accounts/:account/sign-in"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("PATCH", "/accounts/:account"),
        orgApi("POST", "/accounts/:account/health"),
        orgApi("DELETE", "/accounts/:account"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "rename",
      outcome: "works",
      observed: "Saving a new account name relabels the account.",
      proof: "The Accounts page and the apps using it show the new name.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "check-health",
      outcome: "works",
      observed:
        "Checking an account reports Working, Credentials not working, Missing permission, Service unavailable or Check failed.",
      proof: "The status shown on the Accounts page matches the last check.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "disconnect",
      outcome: "works",
      observed:
        "Disconnect account removes it, after warning which apps will need another account selected before they can run.",
      proof:
        "The account is gone from the Accounts page and the listed apps show No account linked.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "disconnect-unused",
      outcome: "works",
      observed: "Disconnecting an account no app uses says No apps use this account.",
      proof: "No app's Accounts tab changes.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-manage",
      outcome: "works",
      observed:
        "The API renames, checks and disconnects an account the same way the dashboard does.",
      proof:
        "The Accounts page shows the new name, the check result, or no longer lists the account.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "used-one-password",
      outcome: "refuses",
      observed:
        "An account that used 1Password says that Executor no longer supports it and to reconnect it and enter the key: in a tool call, in the tool list, in a workflow run and on the account.",
      proof: "After its key is entered again, the account works in every app that uses it.",
      surfaces: ["local-web", "local-api"],
    },
  ],
};

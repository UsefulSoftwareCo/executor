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
  id: "accounts.connect-account",
  title: "Connect new account",
  summary:
    "Connect an account an app needs by entering its fields, such as an API key, following the app's setup guide, and name it.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Accounts", "Connect new account"],
      [
        route("/apps/$appId"),
        http("POST", "/dashboard/api/apps/:app/accounts/app/:requirement/connections"),
        http("POST", "/dashboard/api/apps/:app/accounts/user/:requirement/connections"),
        http("POST", "/dashboard/api/apps/:app/credential-checks"),
      ],
    ),
    reach("local-web", ["After adding an app", "Accounts"], [route("/apps/$appId/setup")]),
    ...hosted(
      ["An app", "Accounts", "Connect new account"],
      [
        orgRoute("/apps/$appId"),
        orgApi("POST", "/apps/:app/accounts/app/:requirement/connections"),
        orgApi("POST", "/apps/:app/accounts/user/:requirement/connections"),
        orgApi("POST", "/apps/:app/credential-checks"),
      ],
    ),
    ...hosted(["After adding an app", "Accounts"], [orgRoute("/apps/$appId/setup")]),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/v1/account-connections"),
        http("GET", "/v1/account-connections/:connection"),
        http("POST", "/v1/account-connections/submit"),
        http("POST", "/v1/account-connections/:connection/cancel"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("POST", "/apps/:app/accounts/app/:requirement/connections"),
        orgApi("POST", "/apps/:app/accounts/user/:requirement/connections"),
        orgApi("POST", "/apps/:app/credential-checks"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "connect-with-fields",
      outcome: "works",
      observed:
        "Filling the fields the app asks for and saving connects the account and links it to the app.",
      proof:
        "The account appears on the Accounts page and on the app's Accounts tab, and the app's tools load.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "validate-credentials",
      outcome: "works",
      observed:
        "Submitting the form checks the credentials and, when the service accepts them, saves the account in the same step.",
      proof: "The account's status is Working.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "rejected-credentials",
      outcome: "refuses",
      observed:
        "Credentials the service rejects are reported on the form, with a fix prompt to copy.",
      proof: "No account is saved.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "setup-guide",
      outcome: "works",
      observed: "Setup guide shows the app's own instructions for getting the credentials.",
      proof: "The guide text matches what the app's version provides.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "new-format-lists-hosts",
      outcome: "works",
      observed:
        "For an app built with apps 2 or later, the form says below the fields that the app can read these values and send them anywhere, and names the hosts the app lists for the connection, if it lists any.",
      proof: "The hosts are those the app's version declares for the service.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "name-account",
      outcome: "works",
      observed: "After connecting, Name this account lets you give the account a label.",
      proof: "The Accounts page shows the label.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-connection-link",
      outcome: "works",
      observed:
        "Creating an account connection through the API returns a link for an app's requirement, and reading the connection reports whether the person finished it.",
      proof: "After the person submits the form, the connection reports the new account.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

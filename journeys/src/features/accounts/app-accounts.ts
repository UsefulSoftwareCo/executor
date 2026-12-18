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
  id: "accounts.app-accounts",
  title: "App accounts",
  summary:
    "Choose which saved accounts an app uses: app accounts, linked by its editors for everyone, and your accounts, linked by each person for themselves.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Accounts", "App accounts, Your accounts"],
      [
        route("/apps/$appId"),
        http("GET", "/dashboard/api/apps/:app/accounts/app"),
        http("GET", "/dashboard/api/apps/:app/accounts/user"),
        http("PUT", "/dashboard/api/apps/:app/accounts/app/:requirement/:account"),
        http("DELETE", "/dashboard/api/apps/:app/accounts/app/:requirement/:account"),
        http("PUT", "/dashboard/api/apps/:app/accounts/user/:requirement/:account"),
        http("DELETE", "/dashboard/api/apps/:app/accounts/user/:requirement/:account"),
      ],
    ),
    ...hosted(
      ["An app", "Accounts", "App accounts, Your accounts"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/accounts/app"),
        orgApi("GET", "/apps/:app/accounts/user"),
        orgApi("PUT", "/apps/:app/accounts/app/:requirement/:account"),
        orgApi("DELETE", "/apps/:app/accounts/app/:requirement/:account"),
        orgApi("PUT", "/apps/:app/accounts/user/:requirement/:account"),
        orgApi("DELETE", "/apps/:app/accounts/user/:requirement/:account"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("POST", "/v1/apps/:app/credential-checks")],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/accounts/app"),
        orgApi("GET", "/apps/:app/accounts/user"),
        orgApi("PUT", "/apps/:app/accounts/app/:requirement/:account"),
        orgApi("DELETE", "/apps/:app/accounts/app/:requirement/:account"),
        orgApi("PUT", "/apps/:app/accounts/user/:requirement/:account"),
        orgApi("DELETE", "/apps/:app/accounts/user/:requirement/:account"),
        orgApi("GET", "/apps/:app/accounts/app/:requirement"),
        orgApi("GET", "/apps/:app/accounts/user/:requirement"),
      ],
    ),
    reach(
      "local-web",
      ["An app", "Accounts", "A requirement"],
      [
        http("GET", "/dashboard/api/apps/:app/accounts/app/:requirement"),
        http("GET", "/dashboard/api/apps/:app/accounts/user/:requirement"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "link-existing",
      outcome: "works",
      observed:
        "Choosing a saved account for an app's requirement links it without copying the credentials.",
      proof: "The tab shows the account under the requirement, and the app's tools use it.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "refused-account",
      outcome: "works",
      observed:
        "When the service stops accepting a linked account, the app's Accounts tab shows the account as Credentials not working, and the account's menu offers Reconnect.",
      proof:
        "After the service revokes the grant and a check runs, the linked account shows Credentials not working.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "reconnect-refused-account",
      outcome: "works",
      observed:
        "Reconnect in a linked OAuth account's menu on the app's Accounts tab opens the service's sign-in, and approving there makes the same saved account work again.",
      proof: "After reconnecting, the app's Accounts tab shows the account as Working again.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "update-credentials-keeps-plain-fields",
      outcome: "works",
      observed:
        "Update credentials in a linked account's menu on the app's Accounts tab opens a form that already holds the account's saved values that are not secret, such as a URL, and leaves its secret fields empty.",
      proof: "The form's non-secret field shows the saved value and its secret field is empty.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "replace-link",
      outcome: "works",
      observed:
        "Linking another account to a requirement that takes one replaces the previous link.",
      proof: "Only the new account is shown under the requirement.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "unlink",
      outcome: "works",
      observed: "Unlink removes the account from the app and keeps the saved account.",
      proof:
        "The requirement shows No account linked, and the account remains on the Accounts page.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "only-editors-link-app-accounts",
      outcome: "refuses",
      observed:
        "People who cannot edit the app are told that people who can edit it can add an app account.",
      proof: "They have no control to link an app account.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "unavailable-account",
      outcome: "fails",
      observed: "A linked account that can no longer be used is shown as Unavailable.",
      proof: "The app's tools that need it do not run with another account instead.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-credential-check",
      outcome: "works",
      observed:
        "Checking an app's credentials through the API reports, per requirement, whether the linked account works.",
      proof: "A requirement with no linked account is reported as missing.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

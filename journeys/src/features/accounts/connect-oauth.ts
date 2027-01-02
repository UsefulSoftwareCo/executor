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
  id: "accounts.connect-oauth",
  title: "Connect an account with OAuth",
  summary:
    "Connect an account by signing in at the service, such as Google or GitHub, and returning to Executor.",
  reaches: [
    reach(
      "local-web",
      [
        "An app",
        "Accounts",
        "Connect new account",
        "Sign in at the service",
        "Connecting your account",
      ],
      [
        route("/apps/$appId"),
        route("/api/oauth/callback"),
        http("POST", "/dashboard/api/accounts/oauth/setup"),
        http("POST", "/dashboard/api/apps/:app/accounts/app/:requirement/connections/oauth"),
        http("POST", "/dashboard/api/apps/:app/accounts/user/:requirement/connections/oauth"),
        http("POST", "/dashboard/api/accounts/oauth/complete"),
        http("GET", "/api/desktop/oauth-returns"),
        http("POST", "/api/desktop/oauth-returns"),
      ],
    ),
    ...hosted(
      ["An app", "Accounts", "Connect new account", "Sign in at the service", "Finishing sign-in"],
      [
        orgRoute("/apps/$appId"),
        route("/oauth/callback"),
        orgApi("GET", "/providers/:provider/oauth/:method/setup"),
        orgApi("POST", "/connections/:connection/oauth/start"),
        orgApi("POST", "/connections/:connection/oauth/complete"),
        http("POST", "/api/oauth/callback/resolve"),
        http("GET", "/api/oauth/callback"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/v1/account-connections/oauth/start"),
        http("POST", "/v1/account-connections/oauth/complete"),
        http("POST", "/v1/account-connections/oauth/find"),
        http("POST", "/v1/account-connections/oauth/setup"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/providers/:provider/oauth/:method/setup"),
        orgApi("POST", "/connections/:connection/oauth/start"),
        orgApi("POST", "/connections/:connection/oauth/complete"),
      ],
    ),
    reach(
      "local-web",
      ["Return from the service's sign-in page"],
      [http("GET", "/api/oauth/callback")],
    ),
  ],
  behaviors: [
    {
      id: "sign-in-at-service",
      outcome: "works",
      observed:
        "Connecting opens the service's sign-in, and approving there returns to Executor with the account connected.",
      proof: "The account appears on the Accounts page and is linked to the app that asked for it.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "oauth-client-details",
      outcome: "works",
      observed:
        "When the service needs your own OAuth client, the form asks for its details and shows the redirect URL and permissions to add. When a client saved for the service is not used because the service does not confirm the app's sign-in address, the form says so and asks for its details once more.",
      proof: "Copy redirect URL copies the address that the service then returns to.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "new-format-lists-hosts",
      outcome: "works",
      observed:
        "For an app built with apps 2 or later, the form says that the app can read your sign-in and send it anywhere, and names the hosts the app lists for the connection, if it lists any. It says nothing there when the app's own OAuth client gets the token and nobody signs in.",
      proof: "The hosts are those the app's version declares for the service.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "own-client-instead-of-executors",
      outcome: "works",
      observed:
        "When Connect finds that no sign-in of Executor's own works with the app, the form says that the app needs your own OAuth client, without an error, and lets you choose a saved one or enter the details of a new one.",
      proof:
        "The notice names the service to create the client with, when the app declares its sign-in address, and the form shows the redirect URL to register.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "choose-sign-in-site",
      outcome: "works",
      observed: "When a service has several OAuth options, their sign-in labels show the site.",
      proof: "Each sign-in option has a distinct label and selects the corresponding OAuth method.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "choose-saved-client",
      outcome: "works",
      observed:
        "When more than one saved OAuth client could sign a new account in, the form asks which one to use and Connect waits until one is chosen.",
      proof:
        "The service's sign-in is for the chosen client, and approving it connects the account.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "old-client-may-not-allow-redirect",
      outcome: "works",
      observed:
        "Reconnecting an account whose OAuth client was saved before Executor's redirect URL changed, when Executor cannot tell whether the client allows the new one, says so, shows the redirect URL to add and offers another client.",
      proof: "Reconnect keeps the current client until the person chooses another.",
      surfaces: ["cloud-web"],
    },
    {
      id: "desktop-return",
      outcome: "works",
      observed:
        "Started from the desktop app, the sign-in finishes in the browser and returns to the desktop app.",
      proof: "The desktop window shows the account connected.",
      surfaces: ["local-web"],
    },
    {
      id: "cancelled-at-service",
      outcome: "refuses",
      observed:
        "Declining at the service says that no account was connected and that you can try again.",
      proof: "No account is added.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "ended-sign-in",
      outcome: "refuses",
      observed: "Returning from a sign-in that has ended says so and to connect again.",
      proof: "No account is added.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "another-user-started-it",
      outcome: "refuses",
      observed:
        "Returning from a sign-in that another Executor user started says to sign in as that user and open the link again.",
      proof: "No account is added to either user.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "api-oauth-start",
      outcome: "works",
      observed:
        "Starting an OAuth connection through the API returns the address to send the person to.",
      proof: "Completing the sign-in there saves the account.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

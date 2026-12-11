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
        "When the service needs your own OAuth client, the form asks for its details and shows the redirect URL and permissions to add.",
      proof: "Copy redirect URL copies the address that the service then returns to.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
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
    {
      id: "on-behalf-of-account",
      outcome: "works",
      observed:
        "When an app exchanges credentials from another connected account, the form lets you choose which connected account to act on behalf of and connects without opening a separate sign-in page.",
      proof:
        "The new account appears connected and linked to the app, and running the app's tool succeeds using the exchanged access.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "on-behalf-of-saved-client",
      outcome: "works",
      observed:
        "Once an OAuth client is saved for a service that exchanges another connected account's token, the form offers that client, and connecting asks only which connected account to act on behalf of.",
      proof: "A second account connects without entering the client's details again.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "on-behalf-of-rejected",
      outcome: "refuses",
      observed:
        "When the service refuses to exchange the chosen account's token, the form shows the refusal and leaves the account unconnected.",
      proof: "No account is added for that service, and the chosen account stays connected.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "on-behalf-of-app-account",
      outcome: "refuses",
      observed:
        "When an app uses one account for everyone and its service connects only by exchanging another connected account's token, the connect dialog offers no form and explains that this works only for accounts each person links for themselves.",
      proof: "The dialog shows the explanation in place of the form, and no account is added.",
      surfaces: ["cloud-web", "self-host-web"],
    },
  ],
};

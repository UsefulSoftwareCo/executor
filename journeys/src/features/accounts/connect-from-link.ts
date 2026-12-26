import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "accounts.connect-from-link",
  title: "Connect account",
  summary:
    "Finish connecting an account from a link your agent gives you, without the agent seeing the credentials.",
  reaches: [
    reach(
      "local-web",
      ["Open the link your agent sent", "Connect account"],
      [
        route("/account-connect/$connectionId"),
        http("POST", "/account-connect/api/read"),
        http("POST", "/account-connect/api/submit"),
        http("POST", "/account-connect/api/oauth/setup"),
        http("POST", "/account-connect/api/oauth/start"),
        http("POST", "/account-connect/api/oauth/complete"),
        http("POST", "/account-connect/api/cancel"),
      ],
    ),
    ...hosted(
      ["Open the link your agent sent", "Connect account"],
      [
        orgRoute("/connections/$connectionId"),
        orgApi("GET", "/connections/:connection"),
        orgApi("POST", "/connections/:connection/submit"),
        orgApi("POST", "/apps/:app/accounts/app/:requirement/browser-profiles"),
      ],
    ),
    reach("mcp", ["Ask your agent to connect an account", "It returns a link to open"]),
    reach(
      "local-web",
      ["Open the link", "Connect account"],
      [
        http("POST", "/account-connect/api/apps/:app/accounts/app/:requirement/connections"),
        http("POST", "/account-connect/api/apps/:app/accounts/user/:requirement/connections"),
        http("POST", "/account-connect/api/apps/:app/accounts/app/:requirement/browser-profiles"),
        http("POST", "/account-connect/api/requests"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "connect-from-link",
      outcome: "works",
      observed:
        "Opening the link shows the account form for the app, and saving says Account connected.",
      proof: "The agent's next call to the app uses the new account.",
    },
    {
      id: "browser-profile",
      outcome: "works",
      observed:
        "A link for an account a browser signs in to names the site and asks for an account name, never for a token, then opens a browser to sign in. A link to reconnect one opens the same browser.",
      proof:
        "The app lists the named account once, and the agent's connection request is complete.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "cancel",
      outcome: "works",
      observed: "Cancelling says Connection cancelled and that no credentials were saved.",
      proof: "No account is added.",
      surfaces: ["local-web"],
    },
    {
      id: "expired-link",
      outcome: "refuses",
      observed:
        "An expired link says This link has expired and to ask your agent for a new connection link.",
      proof: "No account is added.",
      surfaces: ["local-web"],
    },
  ],
};

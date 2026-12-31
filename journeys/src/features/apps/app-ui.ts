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
  id: "apps.app-ui",
  title: "Open app",
  summary: "Open an app's own page in the browser, signing in to it through Executor.",
  reaches: [
    reach(
      "local-web",
      ["An app", "App accounts", "Open browser", "Close the window"],
      [
        route("/apps/$appId/browser"),
        http("GET", "/apps/:app/browser"),
        http("POST", "/api/managed-browser/:app/:action"),
      ],
    ),
    ...hosted(
      ["An app", "App accounts", "Open browser", "Close the window"],
      [orgRoute("/apps/$appId/browser"), orgApi("POST", "/apps/:app/browser/:action")],
    ),
    reach("local-web", ["An app", "Open app"], [route("/apps/$appId"), route("/app-auth")]),
    ...hosted(
      ["An app", "Open app"],
      [orgRoute("/apps/$appId"), route("/app-auth"), orgApi("GET", "/apps/:app/ui")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/v1/app-data/query"),
        http("POST", "/v1/app-data/mutate"),
        http("POST", "/v1/app-data/subscribe"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/ui"),
        orgApi("POST", "/apps/:app/data/query"),
        orgApi("POST", "/apps/:app/data/mutate"),
        orgApi("POST", "/apps/:app/data/subscribe"),
      ],
    ),
    ...hostedApi(
      [
        "Open an app page in a native client's web view",
        "Approve its sign-in with the client's OAuth token",
      ],
      [
        http("GET", "/api/context/identity"),
        orgApi("POST", "/app-sign-ins"),
        http("POST", "/api/context/revoke"),
      ],
    ),
    reach(
      "local-web",
      ["Open app", "The app's page loads and reads its data"],
      [
        http("GET", "/app-auth"),
        http("GET", "/_executor/auth/callback"),
        http("POST", "/_executor/api/query"),
        http("POST", "/_executor/api/mutate"),
        http("POST", "/_executor/api/subscribe"),
      ],
    ),
    reach("cloud-web", ["Open app", "Sign in to the app"], [http("GET", "/app-auth")]),
    reach(
      "self-host-web",
      ["Open app", "The app's page loads and reads its data"],
      [
        http("GET", "/app-auth"),
        http("GET", "/_executor/auth/callback"),
        http("POST", "/_executor/api/query"),
        http("POST", "/_executor/api/mutate"),
        http("POST", "/_executor/api/subscribe"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "managed-viewer",
      outcome: "works",
      observed:
        "Open browser on an account linked to an app shows that profile's website in a new tab, where you can use the site and sign in.",
      proof:
        "After the tab closes, the app's tools use the site with that session, and opening the profile again shows the same session.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "open-page",
      outcome: "works",
      observed: "Open app opens the app's page in a new tab, signed in as you.",
      proof:
        "The app shows data from your linked accounts, including after switching sign-ins on Cloud or self-host.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "script-load-failure",
      outcome: "fails",
      observed:
        "If the browser cannot load one of the app's scripts, the page says This app could not load.",
      proof:
        "The message offers Reload page and does not appear when only an unrelated script is blocked.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "page-follows-deploys",
      outcome: "works",
      observed: "An open app page reloads when the app's active version changes.",
      proof: "After a deploy, the open page shows the new version without being reopened.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "keeps-typed-text",
      outcome: "works",
      observed:
        "When a new version arrives while you are typing on a new-format app's page, the page keeps your text and reloads once you have sent or cleared it.",
      proof:
        "The text is still in its field after the deploy, and the page reloads after it is sent.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "ended-while-open",
      outcome: "works",
      observed:
        "When your sign-in to a new-format app ends while its page is open, the page goes through sign-in again and comes back.",
      proof: "The page starts again on the next refresh or click, and typed text keeps it waiting.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "starts-in-executors-look",
      outcome: "works",
      observed:
        "The page of a new-format app that imports Executor's theme starts with Executor's background, text colour and font, in light and dark, and fits a phone's width.",
      proof:
        "The page looks this way before its own styles say anything, and the app's own styles win.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "not-deployed",
      outcome: "refuses",
      observed:
        "Opening the page of an app with no active version, or whose version has no page, says so.",
      proof: "No page from another version or app is shown.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "ended-sign-in",
      outcome: "refuses",
      observed: "An expired or unusable sign-in attempt says to open the app URL again.",
      proof: "The app page is not opened until a new attempt succeeds.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "app-not-available",
      outcome: "refuses",
      observed:
        "Opening the address of an app that was removed, or that you may not use, shows a page that says the app isn't available.",
      proof: "The page is the same whichever it was, and shows nothing of the app.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "no-app-domain",
      outcome: "refuses",
      observed:
        "On a self-hosted server without an app domain, the page says app pages have no address on this server.",
      proof: "Open app does not open a page.",
      surfaces: ["self-host-web"],
    },
    {
      id: "domain-being-prepared",
      outcome: "fails",
      observed:
        "While the app's domain is still being prepared, the page says so instead of opening the app.",
      proof: "Open app works once the domain is ready.",
      surfaces: ["cloud-web"],
    },
    {
      id: "api-app-data",
      outcome: "works",
      observed:
        "The app data endpoints run an app's own queries and mutations for a caller with access to the app.",
      proof: "A mutation's change is returned by the next query.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "native-open",
      outcome: "works",
      observed:
        "A native client approves an app page's sign-in with its OAuth token and loads the answer in the web view that asked.",
      proof:
        "The phone sees the authorizing user and team. Its web view shows the app page signed in, and another web view cannot use the answer.",
      surfaces: ["cloud-api", "self-host-api"],
    },
    {
      id: "native-refused",
      outcome: "refuses",
      observed:
        "An app sign-in approved with a browser session, an API key, a grant narrowed below full access, or a request already used is refused.",
      proof: "The approval answers 403 and the web view stays signed out of the app page.",
      surfaces: ["cloud-api", "self-host-api"],
    },
    {
      id: "native-sign-out",
      outcome: "works",
      observed: "A native client signs out by revoking its own OAuth grant.",
      proof: "The revoked token can no longer approve an app sign-in.",
      surfaces: ["cloud-api", "self-host-api"],
    },
  ],
};

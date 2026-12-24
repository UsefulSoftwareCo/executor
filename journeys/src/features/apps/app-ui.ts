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
        "In an isolated embedded local web viewer, editors can follow public HTTPS sign-in redirects and popups, check the site in the tab title and close the full-window viewer to save the profile without granting tools public web access. Editors can review one list of origins for resources, frames, restricted viewer redirects and sockets. Wildcards match one label. Tools cannot open third-party or wildcard-only pages. Editors can add shared profiles from App accounts without a per-app grant. Each linked profile has Open browser. Open app and Install as app launch only a custom app page.",
      proof:
        "Connecting a named profile opens an empty session. Checkboxes link profiles for this app only. Each row opens its own site and profile. The viewer can show the chosen site before deferred scripts finish loading. The site fills the window and accepts input. Open browser uses a tab in the current browser. Closing it saves the profile before a tool can use it again. Local on a Mac signs in through a real browser window that stays hidden. The viewer draws the page from the browser's own draw commands, so text stays sharp at any size. Video, canvas and frames from other sites arrive as pictures in just their part of the page. A browser without draw commands sends its whole page that way. Resizing a window or moving it between displays updates the same view without reconnecting. A 4K window can use the full page width. On high-density displays, the page renders at up to twice the viewport resolution on each axis within the capture limit. Drawing pauses and video bitrate drops under pressure, and both recover when playback catches up. Clicks and scrolling still target the same page coordinates. When video stops moving, a lossless image restores fine text and icons at the original size. Scrolling targets the list under the pointer and shows newly rendered rows as the list moves. A burst of wheel events keeps the viewer connected and finishes before the next click or keystroke. Moving frames and audio from the selected tab reach the viewer after a click. The viewer keeps streaming over HTTP if WebRTC is unavailable. Reopening from the same dashboard session resumes the tab and invalidates the previous window’s controls. Another dashboard session or tool cannot take over the tab. Closing the window saves the session and restores tool access. A watcher on another profile does not delay the save. Unlinking keeps the saved profile. Deleting the account clears its sessions without changing the other profiles. Deleting the organization clears every profile it owns. Expired access prompts renewal.",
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
        "The dialog offers Reload page and stays closed when only an unrelated script is blocked.",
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

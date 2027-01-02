import type { Feature } from "../../contracts/feature.ts";
import { cli, http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "local.open-dashboard",
  title: "Open Executor locally",
  summary:
    "Start the Executor that runs on your computer and open its dashboard in a browser that is connected to it.",
  reaches: [
    reach(
      "local-web",
      ["Open the connection link that the CLI or the desktop app gives you", "Dashboard"],
      [
        route("/"),
        http("POST", "/auth/exchange"),
        http("GET", "/auth/session"),
        http("DELETE", "/auth/session"),
      ],
    ),
    reach("cli", ["Run executor"], [cli("executor")]),
    reach(
      "cli",
      ["Run executor service pair", "Open the printed link"],
      [cli("executor service pair")],
    ),
    reach("desktop", ["File", "Open in browser"]),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("POST", "/auth/pair")],
    ),
  ],
  behaviors: [
    {
      id: "cli-opens-dashboard",
      outcome: "works",
      observed:
        "Running executor starts the background Executor, or joins the one already running, and opens the dashboard in a browser.",
      proof: "The browser shows the Apps page of the local dashboard, with no connection prompt.",
      surfaces: ["cli", "local-web"],
    },
    {
      id: "pair-link-connects-browser",
      outcome: "works",
      observed:
        "Opening the link that executor service pair prints connects that browser to the running Executor.",
      proof: "The dashboard loads in the browser, and reloading it stays signed in.",
      surfaces: ["cli", "local-web"],
    },
    {
      id: "desktop-opens-browser",
      outcome: "works",
      observed:
        "File › Open in browser opens the dashboard of the desktop app's Executor in the default browser.",
      proof: "The browser shows the same apps as the desktop window.",
      surfaces: ["desktop", "local-web"],
    },
    {
      id: "unconnected-browser-is-told-how",
      outcome: "refuses",
      observed:
        "A browser that is not connected sees Open Executor locally, with the desktop menu item and the CLI pair command to use.",
      proof: "No app or account appears until the browser is connected.",
      surfaces: ["local-web"],
    },
    {
      id: "used-link-is-refused",
      outcome: "refuses",
      observed:
        "Opening a connection link a second time says that it has expired or was already used.",
      proof: "The browser stays disconnected and shows how to get a new link.",
      surfaces: ["local-web"],
    },
    {
      id: "server-down-offers-retry",
      outcome: "fails",
      observed:
        "When the local server is not running, the page says Server unavailable and offers Retry.",
      proof: "Retry succeeds once the server is started again.",
      surfaces: ["local-web"],
    },
    {
      id: "hidden-tabs-leave-room",
      outcome: "works",
      observed:
        "However many dashboard tabs are open in the background, another one loads. A background tab keeps its title current and is live again once it is shown.",
      proof:
        "With seven tabs in the background the eighth shows the Apps page, and a renamed app has its new name in its tab's title and, once shown, in the list.",
      surfaces: ["local-web"],
    },
    {
      id: "page-that-fails-to-load-offers-reload",
      outcome: "fails",
      observed:
        "When the files of a page cannot be loaded, it says This page couldn’t load, with Reload page and a link to Apps.",
      proof: "Reload page shows the page once its files can be loaded.",
      surfaces: ["local-web"],
    },
    {
      id: "pair-without-server-is-refused",
      outcome: "refuses",
      observed:
        "executor service pair with no background Executor running says that none is running, how to start one, and that nothing was changed.",
      proof: "The command exits with a failure and no link is printed.",
      surfaces: ["cli"],
    },
    {
      id: "api-pair",
      outcome: "works",
      observed:
        "With the API key, the pairing endpoint returns a one-time address that opens a connected dashboard.",
      proof: "Opening the address signs the browser in to the dashboard.",
      surfaces: ["local-api"],
    },
  ],
};

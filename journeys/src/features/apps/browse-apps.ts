import type { Feature } from "../../contracts/feature.ts";
import {
  cli,
  hosted,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
  route,
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.browse-apps",
  title: "Apps",
  summary: "See your apps and the accounts linked to them, and search them by name.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Apps"],
      [
        route("/"),
        route("/apps"),
        http("GET", "/dashboard/api/overview"),
        http("GET", "/dashboard/api/live/overview"),
      ],
    ),
    ...hosted(["Sidebar", "Apps"], [orgRoute(""), orgRoute("/apps"), orgApi("GET", "/inventory")]),
    reach("cli", ["Run executor apps list"], [cli("executor apps list")]),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("GET", "/v1/apps"), http("GET", "/api/apps")],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("GET", "/inventory"), orgApi("GET", "/apps")],
    ),
  ],
  behaviors: [
    {
      id: "list",
      outcome: "works",
      observed:
        "The Apps page lists each app with its linked accounts, and the sidebar shows how many apps there are. The built-in Executor app shows its icon even while the catalog loads. Apps with different tools for each member can show their MCP server's icon.",
      proof: "An app added elsewhere appears in the list after it is added.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "search",
      outcome: "works",
      observed:
        "Typing in Search apps narrows the list to matching apps, and No matching apps when none match.",
      proof: "Clear search restores the full list.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "filter",
      outcome: "works",
      observed:
        "Group and Access narrow the list. Reset appears without moving either filter. When no app matches, the page says No apps match these filters and still shows Search apps and Add app.",
      proof: "Clear filters and Reset each restore all apps that match the current search.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "views",
      outcome: "works",
      observed:
        "The Apps page shows apps as a compact List until Cards is chosen, and keeps the choice.",
      proof: "Reloading the page shows the view that was chosen.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "empty",
      outcome: "works",
      observed:
        "With no apps, the page says No apps yet and offers to connect your agent or add an app.",
      proof: "Adding an app replaces the empty state with the app.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "cli-list",
      outcome: "works",
      observed: "executor apps list prints the apps on the host as JSON, including each app's id.",
      proof: "The ids printed work with the other executor apps commands.",
      surfaces: ["cli"],
    },
    {
      id: "api-list",
      outcome: "works",
      observed: "Listing apps through the API returns them as JSON.",
      proof: "An app added in the dashboard appears in the response.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

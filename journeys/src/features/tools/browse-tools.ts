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
  id: "tools.browse-tools",
  title: "Tools",
  summary:
    "See the tools an app exposes for its linked accounts, what each one needs and returns, and whether it only reads, makes changes or can delete data.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Tools", "A tool"],
      [
        route("/apps/$appId"),
        http("GET", "/dashboard/api/apps/:app/tools"),
        http("GET", "/dashboard/api/apps/:app/tools/:tool"),
        http("GET", "/dashboard/api/live/apps/:app/tools"),
      ],
    ),
    ...hosted(
      ["An app", "Tools", "A tool"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/tools"),
        orgApi("GET", "/apps/:app/tools/:tool"),
        orgApi("GET", "/apps/:app/tools/index"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("GET", "/v1/tools")],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/tools"),
        orgApi("GET", "/apps/:app/tools/:tool"),
        orgApi("GET", "/apps/:app/tools/index"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "list-tools",
      outcome: "works",
      observed:
        "Tools lists the app's tools, each marked Only reads data, Makes changes or Can delete data.",
      proof:
        "The list matches what an agent finds with search for the app. The first read after a redeploy shows the new version's tools and schemas without restarting Executor.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "inspect-tool",
      outcome: "works",
      observed:
        "Choosing a tool shows its inputs and what it returns; Copy tool name copies its path.",
      proof: "The copied path works with the call tool.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "tools-per-account",
      outcome: "works",
      observed:
        "An app that lists tools for each linked account shows the tools of the chosen account.",
      proof: "Linking a different account changes the listed tools accordingly.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "no-tools",
      outcome: "works",
      observed: "An app whose live definition exposes no tools says so.",
      proof: "No tool rows are shown.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "account-needs-reconnect",
      outcome: "fails",
      observed:
        "When a linked account no longer signs in, the tab offers Reconnect and View accounts instead of tools.",
      proof: "After reconnecting, the tools are listed again.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-list",
      outcome: "works",
      observed:
        "Listing tools through the API returns the tools apps expose for their linked accounts.",
      proof: "A tool of a newly added app appears in the list.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

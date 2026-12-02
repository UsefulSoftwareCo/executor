import type { Feature } from "../../contracts/feature.ts";
import { cli, hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.copy-app",
  title: "Make a copy",
  summary: "Copy an app into a new app with fresh history; accounts and app data are not copied.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Settings", "Make a copy"],
      [route("/apps/$appId"), http("POST", "/api/apps/copies")],
    ),
    ...hosted(
      ["An app", "Settings", "Make a copy"],
      [orgRoute("/apps/$appId"), orgApi("POST", "/apps/copies")],
    ),
    reach("cli", ["Run executor apps copy --app with --name"], [cli("executor apps copy")]),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("POST", "/v1/apps/copies")],
    ),
  ],
  behaviors: [
    {
      id: "copy",
      outcome: "works",
      observed: "Make a copy creates a new app with the same source under the new name.",
      proof:
        "The copy's Settings shows Copied from the original, and its Accounts tab has no linked accounts.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "independent-history",
      outcome: "works",
      observed: "Changes saved in the copy do not change the original.",
      proof: "The original's Source tab still shows its own last commit.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "api-copy",
      outcome: "works",
      observed: "Copying an app through the API creates a new app.",
      proof: "The copy appears on the Apps page with its own history.",
      surfaces: ["local-api"],
    },
  ],
};

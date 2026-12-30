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
  id: "apps.rename-app",
  title: "Rename app",
  summary: "Change an app's name.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Settings", "App name", "Rename"],
      [route("/apps/$appId"), http("PATCH", "/dashboard/api/apps/:app/name")],
    ),
    ...hosted(
      ["An app", "Settings", "App name", "Rename"],
      [orgRoute("/apps/$appId"), orgApi("PATCH", "/apps/:app/name")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("PATCH", "/v1/apps/:app/name")],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("PATCH", "/apps/:app/name")],
    ),
  ],
  behaviors: [
    {
      id: "rename",
      outcome: "works",
      observed: "Save name renames the app.",
      proof: "The Apps page and the app's heading show the new name after a reload.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "name-taken",
      outcome: "refuses",
      observed: "A name another app already uses is refused.",
      proof: "The app keeps its previous name.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-rename",
      outcome: "works",
      observed: "Renaming an app through the API changes its name.",
      proof: "Reading the app returns the new name.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

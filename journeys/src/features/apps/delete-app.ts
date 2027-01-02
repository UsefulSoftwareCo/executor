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
  id: "apps.delete-app",
  title: "Delete app",
  summary: "Delete an app; saved accounts and other apps are kept.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Settings", "Delete app"],
      [route("/apps/$appId/delete"), http("DELETE", "/dashboard/api/apps/:app")],
    ),
    ...hosted(
      ["An app", "Settings", "Delete app"],
      [orgRoute("/apps/$appId"), orgApi("DELETE", "/apps/:app")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("DELETE", "/v1/apps/:app")],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("DELETE", "/apps/:app")],
    ),
  ],
  behaviors: [
    {
      id: "delete",
      outcome: "works",
      observed: "Confirming Delete app removes the app.",
      proof:
        "The app is gone from the Apps page, and the accounts it used are still on the Accounts page.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "still-deleting",
      outcome: "works",
      observed:
        "An app with many files stops at once and stays in the Apps list as Deleting… until its files and data are gone; the person can leave the page meanwhile.",
      proof:
        "The app's own page says it is being deleted and offers no tabs, and the app leaves the Apps list by itself.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "managed-app-kept",
      outcome: "refuses",
      observed:
        "The app managed by Executor itself cannot be deleted and is labelled Managed by Executor.",
      proof: "The app is still listed.",
      surfaces: ["local-web"],
    },
    {
      id: "api-delete",
      outcome: "works",
      observed: "Deleting an app through the API removes it.",
      proof: "The app is no longer listed.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

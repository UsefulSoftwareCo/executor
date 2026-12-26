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
  id: "apps.app-page",
  title: "App",
  summary:
    "One app's page: an overview of its accounts, tools and source, with tabs for Accounts, Tools, Skills, Workflows, Schedules, Webhooks, Source, Versions and Settings.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Apps", "An app", "Overview"],
      [
        route("/apps/$appId"),
        http("GET", "/dashboard/api/apps/:app"),
        http("GET", "/dashboard/api/live/apps/:app"),
        http("GET", "/dashboard/api/apps/:app/icon"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Apps", "An app", "Overview"],
      [orgRoute("/apps/$appId"), orgApi("GET", "/apps/:app"), orgApi("GET", "/apps/:app/icon")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("GET", "/v1/apps/:app")],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("GET", "/apps/:app"), orgApi("GET", "/apps/:app/icon")],
    ),
  ],
  behaviors: [
    {
      id: "overview",
      outcome: "works",
      observed:
        "Overview shows the app's linked accounts, a preview of its tools, and its source files.",
      proof: "View all and Open source open the Tools and Source tabs of the same app.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "multiple-tabs",
      outcome: "works",
      observed: "Opening more app overviews in other tabs keeps the local dashboard responsive.",
      proof:
        "With three app overviews open in one browser, each shows its tools and a fourth tab can open Accounts.",
      surfaces: ["local-web"],
    },
    {
      id: "no-version-yet",
      outcome: "works",
      observed:
        "An app that has never been deployed says No version yet and to deploy source to make tools available.",
      proof: "The tools preview is empty until the first deploy.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "source-hidden-without-access",
      outcome: "refuses",
      observed:
        "Someone who can use an app but not inspect its source does not get the Source and Versions tabs.",
      proof: "Those tabs are absent for that person and present for the app's editors.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "unknown-app",
      outcome: "refuses",
      observed:
        "Opening an app that does not exist, or that you cannot use, shows that it was not found.",
      proof: "No other app's details are shown.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-get",
      outcome: "works",
      observed: "Reading one app through the API returns its requirements and active version.",
      proof:
        "An unknown app id answers AppNotFound. On Cloud and self-host, a removed id also answers AppNotFound and a slug in place of the id answers RequestInvalid.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

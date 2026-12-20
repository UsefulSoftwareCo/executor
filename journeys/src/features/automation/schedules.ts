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
  id: "automation.schedules",
  title: "Schedules",
  summary:
    "See the schedules an app declares, enable or pause them, choose how their approvals are answered, and run one now.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Schedules"],
      [
        route("/apps/$appId"),
        http("GET", "/dashboard/api/apps/:app/schedules"),
        http("GET", "/dashboard/api/apps/:app/schedules/definitions"),
        http("PATCH", "/dashboard/api/apps/:app/schedules/:name"),
        http("POST", "/dashboard/api/apps/:app/schedules/:name/run"),
        http("PATCH", "/dashboard/api/apps/:app/schedules/:name/copies/:copy"),
        http("DELETE", "/dashboard/api/apps/:app/schedules/:name/copies/:copy"),
        http("POST", "/dashboard/api/apps/:app/schedules/:name/copies/:copy/run"),
      ],
    ),
    ...hosted(
      ["An app", "Schedules"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/schedules"),
        orgApi("GET", "/apps/:app/schedules/definitions"),
        orgApi("PATCH", "/apps/:app/schedules/:name"),
        orgApi("POST", "/apps/:app/schedules/:name/run"),
        orgApi("PATCH", "/apps/:app/schedules/:name/copies/:copy"),
        orgApi("DELETE", "/apps/:app/schedules/:name/copies/:copy"),
        orgApi("POST", "/apps/:app/schedules/:name/copies/:copy/run"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/apps/:app/schedules"),
        http("GET", "/v1/apps/:app/schedules/definitions"),
        http("PATCH", "/v1/apps/:app/schedules/:name"),
        http("GET", "/v1/apps/:app/schedules/:name/copy"),
        http("PATCH", "/v1/apps/:app/schedules/:name/copies/:copy"),
        http("DELETE", "/v1/apps/:app/schedules/:name/copies/:copy"),
        http("POST", "/v1/apps/:app/schedules/:name/copies/:copy/run"),
        http("GET", "/v1/scheduled-runs"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/schedules"),
        orgApi("GET", "/apps/:app/schedules/definitions"),
        orgApi("PATCH", "/apps/:app/schedules/:name"),
        orgApi("POST", "/apps/:app/schedules/:name/run"),
        orgApi("PATCH", "/apps/:app/schedules/:name/copies/:copy"),
        orgApi("DELETE", "/apps/:app/schedules/:name/copies/:copy"),
        orgApi("POST", "/apps/:app/schedules/:name/copies/:copy/run"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "list",
      outcome: "works",
      observed:
        "Schedules lists each app schedule and your own schedules, with Enabled, Paused or Run active.",
      proof:
        "A schedule declared in the active version is listed; one removed from it says the current version does not declare it.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "enable-and-pause",
      outcome: "works",
      observed: "Enabling a schedule makes it run on its timetable; pausing stops it.",
      proof:
        "The schedule shows Enabled or Paused after a reload, and paused schedules start no runs.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "approval-mode",
      outcome: "works",
      observed:
        "Each schedule can use Browser approvals or Skip approvals for calls that need approval.",
      proof: "With Browser approvals, a run that needs approval appears on the Approvals page.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "run-now",
      outcome: "works",
      observed: "Run now starts a run immediately.",
      proof: "The schedule shows Run active, and the run's tool calls follow.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "needs-account",
      outcome: "refuses",
      observed:
        "An app without the accounts its schedules need says to link an account before its schedules load.",
      proof: "No schedule can be enabled until the account is linked.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "only-editors-change-app-schedules",
      outcome: "refuses",
      observed:
        "People who cannot edit the app are told that only people who can edit it can change its app schedules.",
      proof: "The app schedule keeps its setting.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "not-deployed",
      outcome: "refuses",
      observed: "An app with no version yet says to deploy it before its schedules are available.",
      proof: "No schedule is listed.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-run-now",
      outcome: "works",
      observed: "The API enables, pauses and runs a schedule now.",
      proof: "The run appears in the list of scheduled runs.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "api-invalid-schedule",
      outcome: "refuses",
      observed:
        "The API rejects a NUL character in a schedule name, copy ID, run ID or supplied actor.",
      proof: "The request returns HTTP 400 and identifies the invalid field.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

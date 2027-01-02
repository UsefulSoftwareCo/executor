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
  id: "automation.workflows",
  title: "Workflows",
  summary: "Start an app's workflows with input, follow their runs, and terminate a run.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Workflows"],
      [
        route("/apps/$appId"),
        http("GET", "/dashboard/api/apps/:app/workflows"),
        http("GET", "/dashboard/api/apps/:app/workflow-runs"),
        http("POST", "/dashboard/api/apps/:app/workflow-runs"),
        http("POST", "/dashboard/api/apps/:app/workflow-runs/:run/terminate"),
      ],
    ),
    ...hosted(
      ["An app", "Workflows"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/workflows"),
        orgApi("GET", "/apps/:app/workflow-runs"),
        orgApi("GET", "/apps/:app/workflow-runs/:run"),
        orgApi("POST", "/apps/:app/workflow-runs"),
        orgApi("POST", "/apps/:app/workflow-runs/:run/terminate"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/apps/:app/workflows"),
        http("GET", "/v1/apps/:app/workflow-runs"),
        http("POST", "/v1/apps/:app/workflow-runs"),
        http("GET", "/v1/apps/:app/workflow-runs/:run"),
        http("GET", "/v1/apps/:app/workflow-runs/:run/pinned"),
        http("POST", "/v1/apps/:app/workflow-runs/:run/terminate"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/workflows"),
        orgApi("GET", "/apps/:app/workflow-runs"),
        orgApi("GET", "/apps/:app/workflow-runs/:run"),
        orgApi("POST", "/apps/:app/workflow-runs"),
        orgApi("POST", "/apps/:app/workflow-runs/:run/terminate"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "start",
      outcome: "works",
      observed: "Starting a workflow with input matching its input schema says Workflow started.",
      proof: "A new run appears under All runs with its status.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "invalid-input",
      outcome: "refuses",
      observed: "Input that is not valid JSON says Enter valid JSON and starts nothing.",
      proof: "No new run appears.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "run-details",
      outcome: "works",
      observed: "A run's details show its status, when it started, and its result.",
      proof: "A finished run shows its result, or Completed without a result.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "terminate",
      outcome: "works",
      observed: "Terminate run stops a running workflow.",
      proof: "The run's status changes to terminated and it makes no further calls.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "no-workflows",
      outcome: "works",
      observed: "An app whose version has no workflows says This version has no workflows.",
      proof: "Nothing can be started.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "sign-in-outage",
      outcome: "works",
      observed:
        "When a service's sign-in is down for a moment, a step that sets retries is tried again and the run goes on. A step without retries ends the run as Failed.",
      proof: "No finished step runs again, and the step that was tried again does its work once.",
      surfaces: ["local-api"],
    },
    {
      id: "api-start",
      outcome: "works",
      observed: "POST to an app's workflow runs starts a workflow with the given input.",
      proof: "The run is listed with its status and can be terminated through the API.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

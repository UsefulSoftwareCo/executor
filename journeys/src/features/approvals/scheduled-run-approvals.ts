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
  id: "approvals.scheduled-run-approvals",
  title: "Approvals",
  summary: "Review and answer the tool calls that scheduled runs are waiting on.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Approvals", "Review request"],
      [
        route("/approvals"),
        route("/approvals/$runId"),
        http("GET", "/dashboard/api/scheduled-runs"),
        http("GET", "/dashboard/api/scheduled-runs/:run/approval"),
        http("POST", "/dashboard/api/scheduled-runs/:run/approval"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Approvals", "Review request"],
      [
        orgRoute("/approvals"),
        orgRoute("/approvals/$runId"),
        orgApi("GET", "/scheduled-runs"),
        orgApi("GET", "/scheduled-runs/:run/approval"),
        orgApi("POST", "/scheduled-runs/:run/approval"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/scheduled-runs/:run/approval"),
        http("POST", "/v1/scheduled-runs/:run/approval"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/scheduled-runs"),
        orgApi("GET", "/scheduled-runs/:run/approval"),
        orgApi("POST", "/scheduled-runs/:run/approval"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "waiting-list",
      outcome: "works",
      observed: "Approvals lists scheduled runs waiting for your review, or No approvals waiting.",
      proof: "A scheduled run that needs approval appears in the list.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "approve",
      outcome: "works",
      observed:
        "Approving says your response was saved and approved runs continue in the background.",
      proof: "The run leaves the list and its approved call completes.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "decline",
      outcome: "works",
      observed: "Declining saves your response and the call does not run.",
      proof: "The run leaves the list and the service is unchanged.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "already-answered",
      outcome: "refuses",
      observed: "Opening a request that was already answered or expired cannot be answered again.",
      proof: "The run's outcome does not change.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-answer",
      outcome: "works",
      observed: "The API reads and answers the approval a scheduled run is waiting on.",
      proof: "The run continues or stops according to the answer.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};

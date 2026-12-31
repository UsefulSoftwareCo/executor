import type { Feature } from "../../contracts/feature.ts";
import { cli, hosted, http, reach, route, tool } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "approvals.agent-approvals",
  title: "Review request",
  summary:
    "Approve or decline a tool call an agent wants to make, in the browser, in the MCP client, or through the agent, and let the agent continue.",
  reaches: [
    reach(
      "local-web",
      ["Open the approval link the agent shows", "Review request"],
      [
        route("/mcp/approve/$requestId"),
        http("GET", "/dashboard/api/mcp/approvals/:requestId"),
        http("POST", "/dashboard/api/mcp/approvals/:requestId"),
      ],
    ),
    ...hosted(
      ["Open the approval link the agent shows", "Review request"],
      [
        route("/mcp/approve/$requestId"),
        http("GET", "/api/mcp/approvals/:requestId"),
        http("POST", "/api/mcp/approvals/:requestId"),
      ],
    ),
    reach(
      "mcp",
      ["A call or execute returns approval-required", "Use resume with the requestId"],
      [tool("call"), tool("execute"), tool("resume")],
    ),
    reach(
      "cli",
      ["A command prints approval-required", "Run executor resume with the requestId and --action"],
      [cli("executor resume")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [http("POST", "/v1/tools/resume"), http("POST", "/v1/tools/approvals/prune")],
    ),
  ],
  behaviors: [
    {
      id: "approve-in-browser",
      outcome: "works",
      observed:
        "On the approval page, Just this once approves the call, and the agent's resume continues it.",
      proof: "The tool call completes and appears in the activity log as approved.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "mcp", "cli"],
    },
    {
      id: "remember-approval",
      outcome: "works",
      observed: "Remember this approval approves the call and later calls like it.",
      proof: "A later identical call runs without asking.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "mcp", "cli"],
    },
    {
      id: "decline",
      outcome: "works",
      observed: "Decline refuses the call, and the agent is told it was declined.",
      proof: "The service is unchanged and the call is recorded as denied.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "mcp", "cli"],
    },
    {
      id: "answer-through-agent",
      outcome: "works",
      observed:
        "With approvals through the agent, resume with accept or decline answers the request.",
      proof: "The paused call or program continues, or stops, accordingly.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "client-confirms",
      outcome: "works",
      observed:
        "With approvals in the client, the MCP client's own prompt confirms each call and no Executor approval is asked.",
      proof: "The call completes after the client's confirmation without a resume.",
      surfaces: ["mcp"],
    },
    {
      id: "client-approvals-keep-events",
      outcome: "works",
      observed:
        "With approvals in the client, the client can still list the events its apps emit, subscribe to them and unsubscribe.",
      proof: "Each request is answered instead of refusing the protocol version.",
      surfaces: ["mcp"],
    },
    {
      id: "resume-unavailable",
      outcome: "refuses",
      observed:
        "resume on a request that was answered, expired, ended or not found says why and lists the caller's open requests.",
      proof: "No tool call is repeated.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "cannot-open",
      outcome: "refuses",
      observed:
        "An approval link for someone else's request, or one that no longer exists, says it cannot open this request.",
      proof: "No decision is recorded.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-resume",
      outcome: "works",
      observed:
        "After an approval is answered, resuming the call through the API returns its result.",
      proof: "A declined call resumes with a refusal instead of a result.",
      surfaces: ["local-api"],
    },
  ],
};

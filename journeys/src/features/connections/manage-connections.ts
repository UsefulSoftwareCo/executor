import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "connections.manage-connections",
  title: "Connections",
  summary:
    "Name the access an agent gets: which apps, which tools and events, and who can approve; see connected agents, rename them and revoke them.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Connections", "New connection, or a connection"],
      [
        route("/connections"),
        route("/connections/$connectionId"),
        http("GET", "/dashboard/api/mcp/connections"),
        http("POST", "/dashboard/api/mcp/connections"),
        http("PUT", "/dashboard/api/mcp/connections/:connection"),
        http("POST", "/dashboard/api/mcp/connections/:connection/revoke"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Connections", "New connection, or a connection"],
      [
        orgRoute("/connect"),
        orgRoute("/connect/$connectionId"),
        orgApi("GET", "/mcp-connections"),
        orgApi("POST", "/mcp-connections"),
        orgApi("PUT", "/mcp-connections/:connection"),
        orgApi("POST", "/mcp-connections/:connection/revoke"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Connections", "Connected agents", "Rename"],
      [orgApi("PUT", "/mcp-agents/:agent/name")],
    ),
    ...hosted(
      ["Sidebar", "Connections", "Connected agents", "Revoke agent"],
      [orgApi("GET", "/mcp-agents"), orgApi("POST", "/mcp-agents/:agent/revoke")],
    ),
  ],
  behaviors: [
    {
      id: "create-connection",
      outcome: "works",
      observed:
        "New connection with a name and Use selected apps creates a connection limited to those apps.",
      proof: "A client authorized with it finds tools only from the selected apps.",
    },
    {
      id: "choose-tools",
      outcome: "works",
      observed:
        "For each app, the connection can allow All tools, Read-only tools or Specific tools, and its events.",
      proof: "A tool left out is not found by the client.",
    },
    {
      id: "approval-permissions",
      outcome: "works",
      observed: "A connection can require approval in Executor, or allow its client to approve.",
      proof: "A call needing approval is answered where the connection says.",
    },
    {
      id: "revoke-connection",
      outcome: "works",
      observed: "Revoking a connection ends the access of every client using it.",
      proof: "The client's next request is refused and it must sign in again.",
    },
    {
      id: "rename-agent",
      outcome: "works",
      observed: "Rename gives a connected agent a display name and keeps its program name visible.",
      proof:
        "After a reload, Revoke shows both names and the client still has access. Use original name clears the display name.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "revoke-agent",
      outcome: "works",
      observed: "Revoke agent under Connected agents signs that agent out.",
      proof: "The agent is no longer listed and its next request is refused.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "run-on-shared-account",
      outcome: "works",
      observed:
        "An app with an account linked for everyone, which accepts personal accounts without needing one, can run on the shared account alone.",
      proof: "The connection saves with the app running as Shared account.",
    },
    {
      id: "app-not-deployed",
      outcome: "refuses",
      observed:
        "An app with no version yet cannot have individual tools chosen and says to deploy it first.",
      proof: "Only All tools is available for it.",
    },
  ],
};

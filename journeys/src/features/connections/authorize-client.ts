import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "connections.authorize-client",
  title: "Connect to Executor",
  summary:
    "When an MCP client signs in, choose what it can reach and how its approvals are answered, and allow it.",
  reaches: [
    reach(
      "cloud-web",
      [
        "Add Executor in an MCP client that signs in only on the issuer's own origin",
        "Connect to Executor",
        "Organization, Access, Approvals, Tools",
        "Connect",
      ],
      [
        http("*", "/api/auth/oauth2/authorize"),
        http("*", "/api/auth/oauth2/token"),
        http("*", "/api/auth/oauth2/register"),
        http("*", "/api/auth/oauth2/introspect"),
        http("*", "/api/auth/oauth2/revoke"),
        http("*", "/api/auth/oauth2/device-authorization"),
      ],
    ),
    reach(
      "local-web",
      [
        "Add Executor in an MCP client",
        "Connect to Executor",
        "Access, Approvals, Tools",
        "Connect",
      ],
      [
        route("/mcp/authorize"),
        http("*", "/mcp"),
        http("*", "/api/auth/*"),
        http("GET", "/.well-known/oauth-authorization-server"),
        http("GET", "/.well-known/oauth-protected-resource/mcp"),
        http("GET", "/dashboard/api/mcp/connections/:connection"),
      ],
    ),
    ...hosted(
      [
        "Add Executor in an MCP client",
        "Connect to Executor",
        "Organization, Access, Approvals, Tools",
        "Connect",
      ],
      [
        route("/mcp/authorize"),
        http("*", "/mcp"),
        http("*", "/org/:organization/mcp"),
        http("*", "/api/auth/*"),
        http("GET", "/.well-known/oauth-authorization-server"),
        http("GET", "/.well-known/oauth-protected-resource/mcp"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "allow-all-apps",
      outcome: "works",
      observed:
        "Choosing All apps and Connect lets the client use every app you can use, including ones added later.",
      proof:
        "The client's search finds tools from every app, and the connection is listed on the Connections page.",
    },
    {
      id: "use-a-connection",
      outcome: "works",
      observed:
        "Choosing One of your connections limits the client to what that connection allows. If your local server changes address, you can sign in with the updated URL for the same connection.",
      proof: "The client finds only the tools the connection grants.",
    },
    {
      id: "approval-choice",
      outcome: "works",
      observed:
        "Approvals can be answered In your browser, In your client, Through your agent, or Automatic, where Executor does not ask.",
      proof: "A call needing approval is then answered in the chosen place.",
    },
    {
      id: "choose-organization",
      outcome: "works",
      observed:
        "On a hosted server, the client connects to the chosen organization even when the browser hides the referring page.",
      proof: "The client's tools are that organization's apps.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "cancel",
      outcome: "refuses",
      observed: "Cancel does not connect the client.",
      proof: "The client stays unauthorized and no connection is added.",
    },
    {
      id: "failed-request",
      outcome: "fails",
      observed:
        "A failed request explains how to retry. Hosted sign-in distinguishes browser verification failures from loss of organization access.",
      proof: "No connection is added.",
    },
  ],
};

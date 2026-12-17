import type { Feature } from "../../contracts/feature.ts";
import { hostedApi, http, orgApi } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "connections.fork-archived-organization",
  title: "Archived organization agent access",
  summary:
    "An archived organization refuses agent connections, new and existing, until an owner unarchives it.",
  reaches: [
    ...hostedApi(
      ["Call the organization's HTTP API or MCP endpoint with a key, token or sign-in code"],
      [
        orgApi("GET", "/mcp-connections"),
        orgApi("POST", "/mcp-connections"),
        http("*", "/mcp"),
        http("*", "/api/auth/*"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "refuses-agents",
      outcome: "refuses",
      observed:
        "While an organization is archived, its API keys and MCP sign-ins stop working, and a new API key, saved MCP connection or CLI sign-in for it is refused, each saying the organization is archived.",
      proof:
        "The refusal names the organization as archived, and a signed-in browser still opens the organization.",
    },
    {
      id: "unarchive-restores-agents",
      outcome: "works",
      observed:
        "After an owner unarchives the organization, the same API keys and MCP sign-ins work again, and new keys, connections and CLI sign-ins are accepted.",
      proof: "The calls refused while archived now succeed.",
    },
  ],
};

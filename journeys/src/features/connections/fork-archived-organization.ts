import type { Feature } from "../../contracts/feature.ts";
import { hosted, hostedApi, http, orgApi, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "connections.fork-archived-organization",
  title: "Archived organization agent access",
  summary:
    "An archived organization refuses agent connections, new and existing, until an owner unarchives it, and the pages that choose an organization for an agent or the front page never offer it.",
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
    reach(
      "cloud-web",
      ["Add Executor in an MCP client that signs in with OAuth", "Connect to Executor"],
      [route("/mcp/authorize")],
    ),
    reach(
      "self-host-web",
      ["Add Executor in an MCP client that signs in with OAuth", "Connect to Executor"],
      [route("/mcp/authorize")],
    ),
    ...hosted(
      ["Account menu", "Account settings", "Tokens", "Create token"],
      [route("/account/tokens")],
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
    {
      id: "consent-skips-archived",
      outcome: "works",
      observed:
        "When an MCP client asks to connect, the sign-in offers only the organizations that are not archived. With none left it says there are no active organizations and offers no Connect.",
      proof:
        "The organization the person belongs to that is archived is absent from the sign-in, and the active one is named.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "token-scope-skips-archived",
      outcome: "works",
      observed:
        "Create token offers the organizations that are not archived, and Full account, as the token's scope.",
      proof:
        "The scope choices list the active organization and Full account, not the archived one.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "front-page-skips-archived",
      outcome: "works",
      observed:
        "Going to the front page from inside the dashboard opens the last active organization, not an archived one that was remembered.",
      proof:
        "The address is the active organization's, and the archived one's banner is not shown.",
      surfaces: ["cloud-web", "self-host-web"],
    },
  ],
};

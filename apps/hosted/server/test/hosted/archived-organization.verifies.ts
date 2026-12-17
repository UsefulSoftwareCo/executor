import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-archived-organization",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api", "mcp"],
  tests: {
    "refuses-agents-until-unarchived": {
      title:
        "an archived organization refuses its API key, its OAuth token, new API keys, new saved MCP connections and new CLI sign-ins by name, still opens in the browser, and accepts them all again once unarchived",
      verifies: [
        "connections.fork-archived-organization/refuses-agents",
        "connections.fork-archived-organization/unarchive-restores-agents",
        "http cloud GET /api/organizations/:organization/mcp-connections",
        "http cloud POST /api/organizations/:organization/mcp-connections",
        "http cloud * /api/auth/*",
        "http cloud * /mcp",
        "http self-host GET /api/organizations/:organization/mcp-connections",
        "http self-host POST /api/organizations/:organization/mcp-connections",
        "http self-host * /api/auth/*",
        "http self-host * /mcp",
      ],
    },
  },
} as const satisfies TestFile;

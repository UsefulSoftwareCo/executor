import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp-scoped-oauth",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "authorize-saved-connection": {
      title:
        "a newly registered client can sign in to a saved connection on the current server address, with only that connection's access",
      verifies: [
        "http local GET /.well-known/oauth-protected-resource/mcp",
        "http local * /api/auth/*",
        "http local POST /dashboard/api/mcp/connections",
        "http local GET /dashboard/api/mcp/connections",
        "http local POST /dashboard/api/mcp/connections/:connection/revoke",
        "http local GET /mcp/whoami",
      ],
    },
  },
} as const satisfies TestFile;

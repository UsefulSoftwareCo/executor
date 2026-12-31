import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp-connection-approval",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "asks-in-browser": {
      title:
        "a client can sign in to a connection that requires browser approval only with that setting, and its calls then wait for the browser however they are made",
      verifies: ["http local * /api/auth/*", "http local GET /mcp/whoami"],
    },
    "edits-keep-approval": {
      title:
        "saving a connection in the dashboard neither adds nor removes the browser approval it requires",
      verifies: [
        "http local * /api/auth/*",
        "http local GET /dashboard/api/mcp/connections/:connection",
        "http local PUT /dashboard/api/mcp/connections/:connection",
        "http local POST /dashboard/api/mcp/connections",
      ],
    },
  },
} as const satisfies TestFile;

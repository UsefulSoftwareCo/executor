import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp-tool-mode",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "administrator-key-uses-url-tool-mode": {
      title:
        "whoami with the administrative key reports the URL's tool_mode, the default tool mode when it names none, and refuses a repeated or unknown one",
      verifies: ["http local GET /mcp/whoami"],
    },
    "connection-keeps-tool-mode": {
      title:
        "a connection stores the tool mode it is saved with, reads as the default tool mode without one, and keeps it through an update that names none",
      verifies: [
        "http local POST /dashboard/api/mcp/connections",
        "http local PUT /dashboard/api/mcp/connections/:connection",
        "http local GET /dashboard/api/mcp/connections",
      ],
    },
  },
} as const satisfies TestFile;

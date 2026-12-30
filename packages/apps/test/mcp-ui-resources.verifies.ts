import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-ui-resources",
  kind: "invariant",
  tests: {
    "reads-only-declared-pages": {
      title:
        "an MCP router tells the server Executor supports MCP Apps, keeps each tool's _meta, and reads a ui:// page a tool names but refuses any other URI without asking the server",
      invariant: "mcp-router-ui-resources",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-per-member-icons",
  kind: "invariant",
  tests: {
    "server-icons-kept-when-tools-are-per-member": {
      title:
        "activating a version keeps its MCP server's light and dark icons even when tools/list requires a member",
      invariant: "apps-host-per-member-app-keeps-server-icons",
    },
  },
} as const satisfies TestFile;

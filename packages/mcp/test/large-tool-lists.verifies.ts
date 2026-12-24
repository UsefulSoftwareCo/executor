import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-large-tool-lists",
  kind: "invariant",
  tests: {
    "a-program-keeps-names-not-definitions": {
      title:
        "a running program holds none of the tool definitions of the apps it uses, and still describes a tool, refuses an account choice and calls each tool as it is defined",
      invariant: "mcp-program-holds-no-tool-definitions",
    },
    "an-unreadable-definition-affects-its-own-tool": {
      title:
        "describing tools reads each app's list once, and when a program's later read of a list fails, never answers or no longer has the tool, only that app's tools say so, within the usual wait",
      invariant: "mcp-unreadable-tool-definition-stays-contained",
    },
  },
} as const satisfies TestFile;

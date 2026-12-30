import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-stdio",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "local-only": {
      title:
        "a local app discovers and calls a stdio server, and the same app on a host without process access cannot launch it",
      verifies: ["tools.find-and-call/local-stdio"],
    },
  },
} as const satisfies TestFile;

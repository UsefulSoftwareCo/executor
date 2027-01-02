import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-multi-account-reconnect-isolation",
  kind: "surface",
  surfaces: ["mcp", "local-api"],
  tests: {
    "healthy-account-keeps-working": {
      title:
        "when one account in a many-account app needs reconnection, MCP search, describe, call, execute and schedules keep working on the healthy account while reporting the broken account and failing calls that target it directly",
      verifies: ["mcp search", "mcp describe", "mcp call", "tools.find-and-call/unavailable-app"],
    },
  },
} as const satisfies TestFile;

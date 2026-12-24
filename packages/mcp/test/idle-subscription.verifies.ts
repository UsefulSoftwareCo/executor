import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-idle-subscription",
  kind: "invariant",
  tests: {
    "rests-when-the-gateway-speaks": {
      title:
        "a session whose gateway sends the keep-alives writes to an idle subscription once in ten minutes, and any other session about every five seconds",
      invariant: "mcp-idle-sessions-rest",
    },
  },
} as const satisfies TestFile;

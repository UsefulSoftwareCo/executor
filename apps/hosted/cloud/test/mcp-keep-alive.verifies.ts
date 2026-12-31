import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-keep-alive",
  kind: "invariant",
  tests: {
    "somebody-always-speaks": {
      title:
        "an idle connection gets a keep-alive every five seconds whichever versions of the gateway and the session meet, and the session rests only when the gateway says it speaks",
      invariant: "cloud-mcp-keep-alives-survive-a-deploy",
    },
  },
} as const satisfies TestFile;

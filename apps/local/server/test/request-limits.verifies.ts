import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-request-limits",
  kind: "surface",
  surfaces: ["mcp", "local-api"],
  tests: {
    "requests-over-a-limit-are-refused": {
      title:
        "an MCP request over 64 MiB, a sign-in request over 1 MiB and an API request over 64 MiB are answered 413 with the limit, and large requests within them are answered",
      verifies: [
        "tools.find-and-call/request-too-large",
        "http local * /mcp",
        "http local * /api/auth/*",
        "http local POST /v1/feedback",
      ],
    },
  },
} as const satisfies TestFile;

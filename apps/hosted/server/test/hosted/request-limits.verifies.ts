import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-request-limits",
  kind: "surface",
  surfaces: ["mcp", "self-host-api"],
  tests: {
    "requests-over-a-limit-are-refused": {
      title:
        "on self-host, an MCP or API request over 64 MiB and a sign-in request over 1 MiB are answered 413 with the limit, and a large MCP call within it is answered",
      verifies: [
        "tools.find-and-call/request-too-large",
        "http self-host * /mcp",
        "http self-host * /api/auth/*",
        "http self-host POST /api/organizations/:organization/groups",
      ],
    },
  },
} as const satisfies TestFile;

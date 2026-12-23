import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-restarts",
  kind: "invariant",
  tests: {
    "say-what-happened": {
      title:
        "a request lost to a deploy or a memory reset is answered with the reason and to check before running it again, and every other failure stays as it was",
      invariant: "cloud-mcp-restarts-say-what-happened",
    },
  },
} as const satisfies TestFile;

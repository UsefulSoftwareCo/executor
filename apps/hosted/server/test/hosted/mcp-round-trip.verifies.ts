import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-mcp",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "lists-tools-then-skills": {
      title: "lists its tools with an API key, then calls skills",
      verifies: ["mcp skills"],
    },
  },
} as const satisfies TestFile;

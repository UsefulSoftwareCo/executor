import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "lists-tools-then-skills": {
      title: "lists its tools, then calls skills",
      verifies: ["mcp skills", "skills.read-skills/list-skills"],
    },
  },
} as const satisfies TestFile;

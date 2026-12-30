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
    "reads-the-app-publishing-skill": {
      title:
        "reads the Executor app's app-publishing skill, which covers listing files for Apps v1 and v2, and the entry skill tells agents when to read it",
      verifies: ["mcp skills", "skills.read-skills/read-skill"],
    },
  },
} as const satisfies TestFile;

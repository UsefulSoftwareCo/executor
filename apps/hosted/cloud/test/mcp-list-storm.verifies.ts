import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-list-storm",
  kind: "invariant",
  tests: {
    "everyone-is-answered": {
      title:
        "up to 900 list requests of one caller arriving at once are all answered, with a slow database, where unshared reads refuse some",
      invariant: "cloud-mcp-list-storm-is-answered",
    },
  },
} as const satisfies TestFile;

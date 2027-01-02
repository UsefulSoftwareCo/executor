import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-deployed-format",
  kind: "surface",
  surfaces: ["local-api", "mcp"],
  tests: {
    "a-deploy-names-its-format": {
      title: "both ways of deploying answer which app format was built",
      verifies: [
        "apps.deploy/format-is-said",
        "http local POST /v1/apps/deploy",
        "http local POST /api/apps/:app/deploy",
      ],
    },
    "a-failed-program-names-the-format-it-built": {
      title: "a program that deploys an app and then throws still answers which format was built",
      verifies: [
        "tools.execute/built-format-outlives-a-failure",
        "mcp execute",
        "mcp call",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;

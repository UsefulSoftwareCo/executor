import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-deployed-format",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api", "mcp"],
  tests: {
    "a-deploy-names-its-format": {
      title:
        "both ways of deploying answer which app format was built, and saving source without deploying does not",
      verifies: [
        "apps.deploy/format-is-said",
        "http cloud POST /api/organizations/:organization/apps/deploy",
        "http cloud POST /api/organizations/:organization/apps/:app/deploy",
        "http self-host POST /api/organizations/:organization/apps/deploy",
        "http self-host POST /api/organizations/:organization/apps/:app/deploy",
      ],
    },
    "an-agents-deploy-names-its-format": {
      title:
        "an agent's call that deploys an app lists which app format was built, also after the Executor app got another name",
      verifies: ["mcp call"],
    },
  },
} as const satisfies TestFile;

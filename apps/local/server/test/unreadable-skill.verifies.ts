import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-unreadable-skill",
  kind: "surface",
  surfaces: ["local-api", "mcp"],
  tests: {
    "only-the-unreadable-skill-is-left-out": {
      title:
        "an app with skill files that cannot be read deploys with a warning for each that names the file and the reason, and one that names a skill whose header is too long to check, while its tools and its other skills work, also when a page of one is opened by its file name; once the files are fixed it deploys without those warnings and serves them all",
      verifies: [
        "apps.deploy/unreadable-skill-is-named",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;

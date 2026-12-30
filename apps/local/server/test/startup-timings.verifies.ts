import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-startup-timings",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "before-collector": {
      title:
        "serve accounts for startup from process launch through the data directory lock before the collector starts",
      verifies: ["local.background-server/startup-timings", "cli executor serve"],
    },
  },
} as const satisfies TestFile;

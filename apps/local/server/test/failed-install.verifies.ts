import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-failed-install",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "says-why": {
      title:
        "a deploy whose apps package or imported package cannot be downloaded gives the real error as its reason, and asks to check the registry only when the connection failed",
      verifies: [
        "apps.deploy/failed-install-says-why",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;

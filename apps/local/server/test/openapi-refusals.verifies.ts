import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-openapi-refusals",
  kind: "surface",
  surfaces: ["local-api", "mcp"],
  tests: {
    "states-api-message": {
      title:
        "a 403 and an undescribed 400 show the agent the service's own message, from an imported OpenAPI tool and from an app's own request, and nothing else from the body",
      verifies: [
        "tools.find-and-call/call-service-refusal",
        "mcp call",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-mcp-sign-in-app-management",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "all-apps-manages-apps-only": {
      title:
        "an MCP sign-in approved for all apps deploys its user's apps, and no other organization API accepts it",
      verifies: [
        "http cloud POST /api/organizations/:organization/apps/:app/deploy",
        "http self-host POST /api/organizations/:organization/apps/:app/deploy",
      ],
    },
    "connection-only-lists-its-apps": {
      title:
        "an MCP sign-in approved for a scoped connection lists its apps and cannot read, create, change or deploy them",
      verifies: [
        "http cloud POST /api/organizations/:organization/apps/:app/deploy",
        "http self-host POST /api/organizations/:organization/apps/:app/deploy",
      ],
    },
    "document-names-the-sign-ins": {
      title: "the API document names the MCP sign-in on exactly the operations that accept it",
      verifies: ["http cloud GET /openapi.json", "http self-host GET /openapi.json"],
    },
  },
} as const satisfies TestFile;

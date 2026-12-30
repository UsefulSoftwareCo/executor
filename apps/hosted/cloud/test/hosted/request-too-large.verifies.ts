import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-request-too-large",
  kind: "surface",
  surfaces: ["mcp", "cloud-api"],
  tests: {
    "mcp-refuses-an-oversized-request": {
      title:
        "an MCP request past Cloud's limit is refused with 413 and a message giving the limit, and a call within it still answers",
      verifies: ["tools.find-and-call/request-too-large", "http cloud * /mcp"],
    },
    "sign-in-endpoints-refuse-an-oversized-body": {
      title: "a sign-in endpoint refuses a body past Cloud's limit with 413 before handling it",
      verifies: ["http cloud * /api/auth/*"],
    },
    "api-refuses-a-body-over-the-default-limit": {
      title:
        "an API body past Cloud's default limit is refused with 413 and a message giving the limit, before the endpoint handles it",
      verifies: ["http cloud POST /api/organizations/:organization/groups"],
    },
    "api-body-limit-counts-the-bytes-sent": {
      title:
        "an API body just under or exactly at Cloud's default limit reaches the endpoint, and a compressed body is measured as sent, never expanded",
      verifies: ["http cloud POST /api/organizations/:organization/groups"],
    },
    "app-source-is-read-past-the-default-limit": {
      title:
        "app source past Cloud's default body limit but within the source limit is created, committed, or read and checked for deploy, not refused as too large",
      verifies: [
        "http cloud POST /api/organizations/:organization/apps/deploy",
        "http cloud POST /api/organizations/:organization/apps",
        "http cloud POST /api/organizations/:organization/apps/:app/commits",
        "http cloud POST /api/organizations/:organization/apps/:app/deploy",
      ],
    },
    "inputs-are-read-past-the-default-limit": {
      title:
        "tool, workflow and app data input past Cloud's default body limit but within its own limit reaches the endpoint, not refused as too large",
      verifies: [
        "http cloud POST /api/organizations/:organization/apps/:app/tools/call",
        "http cloud POST /api/organizations/:organization/apps/:app/tools/run",
        "http cloud POST /api/organizations/:organization/apps/:app/workflow-runs",
        "http cloud POST /api/organizations/:organization/apps/:app/data/query",
        "http cloud POST /api/organizations/:organization/apps/:app/data/mutate",
        "http cloud POST /api/organizations/:organization/apps/:app/data/subscribe",
      ],
    },
    "mcp-reads-a-request-past-the-default-limit": {
      title:
        "an MCP tool call carrying 20 MiB of input, as an agent sending files does, is answered, not refused as too large",
      verifies: ["http cloud * /mcp"],
    },
    "large-tool-input-reaches-the-app-and-its-service": {
      title:
        "a tool call carrying 10 MiB of input runs through MCP and both API endpoints, and the app receives all of it and sends all of it on to another service",
      verifies: [
        "http cloud * /mcp",
        "http cloud POST /api/organizations/:organization/apps/:app/tools/call",
        "http cloud POST /api/organizations/:organization/apps/:app/tools/run",
      ],
    },
    "organization-icons-up-to-their-limit-are-accepted": {
      title:
        "an organization icon of the largest size the product allows, sent base64-encoded past Cloud's default body limit, is uploaded and accepted when creating a team",
      verifies: [
        "http cloud POST /api/organizations/:organization/icon",
        "http cloud POST /api/onboarding/create",
      ],
    },
  },
} as const satisfies TestFile;

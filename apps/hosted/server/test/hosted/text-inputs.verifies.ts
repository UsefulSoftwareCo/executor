import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-text-inputs",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    groups: {
      title:
        "NUL in a group's name, description, member, revision or ID is refused by name, and the groups stay as they were",
      verifies: [
        "organizations.groups/api-invalid-text",
        "http cloud GET /api/organizations/:organization/groups",
        "http cloud POST /api/organizations/:organization/groups",
        "http cloud GET /api/organizations/:organization/groups/:group",
        "http cloud PATCH /api/organizations/:organization/groups/:group",
        "http cloud DELETE /api/organizations/:organization/groups/:group",
        "http self-host GET /api/organizations/:organization/groups",
        "http self-host POST /api/organizations/:organization/groups",
        "http self-host GET /api/organizations/:organization/groups/:group",
        "http self-host PATCH /api/organizations/:organization/groups/:group",
        "http self-host DELETE /api/organizations/:organization/groups/:group",
      ],
    },
    "saved-text": {
      title:
        "NUL in the name of an MCP connection, app, API key, person or organization, in a workflow's name or key, in an account's text, or in an ID in the address is refused, a field that is never saved or looked up may hold it, and an account ID that holds it is answered like any unknown account",
      verifies: [
        "http cloud GET /api/organizations/:organization/mcp-connections",
        "http cloud POST /api/organizations/:organization/mcp-connections",
        "http cloud POST /api/organizations/:organization/mcp-agents/:agent/revoke",
        "http cloud POST /api/organizations/:organization/apps/deploy",
        "http cloud GET /api/organizations/:organization/apps/:app",
        "http cloud PATCH /api/organizations/:organization/apps/:app/access",
        "http cloud GET /api/organizations/:organization/accounts/:account",
        "http cloud PATCH /api/organizations/:organization/accounts/:account",
        "http cloud PUT /api/organizations/:organization/apps/:app/accounts/user/:requirement/:account",
        "http cloud GET /api/organizations/:organization/apps/:app/workflow-runs",
        "http cloud POST /api/organizations/:organization/apps/:app/workflow-runs",
        "http self-host GET /api/organizations/:organization/mcp-connections",
        "http self-host POST /api/organizations/:organization/mcp-connections",
        "http self-host POST /api/organizations/:organization/mcp-agents/:agent/revoke",
        "http self-host POST /api/organizations/:organization/apps/deploy",
        "http self-host GET /api/organizations/:organization/apps/:app",
        "http self-host PATCH /api/organizations/:organization/apps/:app/access",
        "http self-host GET /api/organizations/:organization/accounts/:account",
        "http self-host PATCH /api/organizations/:organization/accounts/:account",
        "http self-host PUT /api/organizations/:organization/apps/:app/accounts/user/:requirement/:account",
        "http self-host GET /api/organizations/:organization/apps/:app/workflow-runs",
        "http self-host POST /api/organizations/:organization/apps/:app/workflow-runs",
      ],
    },
    "account-labels": {
      title:
        "NUL in the label of a new account is refused by name, a reconnect, which keeps the account's label, is not refused for it, and an account slot whose name holds it is answered like any unknown slot",
      verifies: [
        "http cloud POST /api/organizations/:organization/connections/:connection/submit",
        "http cloud POST /api/organizations/:organization/apps/:app/accounts/user/:requirement/connections",
        "http cloud GET /api/organizations/:organization/apps/:app/accounts/user/:requirement",
        "http self-host POST /api/organizations/:organization/connections/:connection/submit",
        "http self-host POST /api/organizations/:organization/apps/:app/accounts/user/:requirement/connections",
        "http self-host GET /api/organizations/:organization/apps/:app/accounts/user/:requirement",
      ],
    },
  },
} as const satisfies TestFile;

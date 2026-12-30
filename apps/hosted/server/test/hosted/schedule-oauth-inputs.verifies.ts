import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-schedule-oauth-inputs",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "schedule-parameters": {
      title:
        "NUL in a schedule name, copy ID or run ID is rejected before lookup and unknown runs remain unavailable",
      verifies: [
        "automation.schedules/api-invalid-schedule",
        "http cloud PATCH /api/organizations/:organization/apps/:app/schedules/:name",
        "http cloud POST /api/organizations/:organization/apps/:app/schedules/:name/run",
        "http cloud PATCH /api/organizations/:organization/apps/:app/schedules/:name/copies/:copy",
        "http cloud POST /api/organizations/:organization/apps/:app/schedules/:name/copies/:copy/run",
        "http cloud DELETE /api/organizations/:organization/apps/:app/schedules/:name/copies/:copy",
        "http cloud GET /api/organizations/:organization/scheduled-runs/:run/approval",
        "http cloud POST /api/organizations/:organization/scheduled-runs/:run/approval",
        "http self-host PATCH /api/organizations/:organization/apps/:app/schedules/:name",
        "http self-host POST /api/organizations/:organization/apps/:app/schedules/:name/run",
        "http self-host PATCH /api/organizations/:organization/apps/:app/schedules/:name/copies/:copy",
        "http self-host POST /api/organizations/:organization/apps/:app/schedules/:name/copies/:copy/run",
        "http self-host DELETE /api/organizations/:organization/apps/:app/schedules/:name/copies/:copy",
        "http self-host GET /api/organizations/:organization/scheduled-runs/:run/approval",
        "http self-host POST /api/organizations/:organization/scheduled-runs/:run/approval",
      ],
    },
    "oauth-client-id": {
      title:
        "NUL in a client ID prevents a registration or edit and leaves the saved revision usable",
      verifies: [
        "accounts.oauth-clients/api-invalid-client-id",
        "http cloud GET /api/organizations/:organization/oauth-clients",
        "http cloud POST /api/organizations/:organization/oauth-clients",
        "http cloud PATCH /api/organizations/:organization/oauth-clients/:client",
        "http self-host GET /api/organizations/:organization/oauth-clients",
        "http self-host POST /api/organizations/:organization/oauth-clients",
        "http self-host PATCH /api/organizations/:organization/oauth-clients/:client",
      ],
    },
  },
} as const satisfies TestFile;

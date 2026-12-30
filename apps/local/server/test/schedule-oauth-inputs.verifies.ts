import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-schedule-oauth-inputs",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "schedule-parameters": {
      title:
        "schedule routes reject NUL in names, copy and run IDs and actors while valid names still resolve",
      verifies: [
        "automation.schedules/api-invalid-schedule",
        "http local PATCH /v1/apps/:app/schedules/:name",
        "http local GET /v1/apps/:app/schedules/:name/copy",
        "http local GET /v1/apps/:app/schedules/definitions",
        "http local PATCH /v1/apps/:app/schedules/:name/copies/:copy",
        "http local POST /v1/apps/:app/schedules/:name/copies/:copy/run",
        "http local DELETE /v1/apps/:app/schedules/:name/copies/:copy",
        "http local POST /dashboard/api/apps/:app/schedules/:name/run",
        "http local GET /dashboard/api/scheduled-runs/:run/approval",
        "http local POST /dashboard/api/scheduled-runs/:run/approval",
      ],
    },
    "oauth-client-id": {
      title: "NUL in a client ID prevents a registration or edit while the secret can contain NUL",
      verifies: [
        "accounts.oauth-clients/api-invalid-client-id",
        "http local POST /v1/oauth-clients",
        "http local GET /v1/oauth-clients",
        "http local PATCH /v1/oauth-clients/:client",
      ],
    },
  },
} as const satisfies TestFile;

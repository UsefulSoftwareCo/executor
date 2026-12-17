import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-organization-archive",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "only-owners-archive": {
      title:
        "only an organization's owner can archive or unarchive it; a member is refused and the organization stays as it was",
      verifies: [
        "http cloud PUT /api/organizations/:organization/archive",
        "http cloud DELETE /api/organizations/:organization/archive",
        "http self-host PUT /api/organizations/:organization/archive",
        "http self-host DELETE /api/organizations/:organization/archive",
      ],
    },
    "archive-is-idempotent": {
      title:
        "archiving an archived organization keeps its original archive time, and unarchiving a live one changes nothing",
      verifies: [
        "http cloud PUT /api/organizations/:organization/archive",
        "http cloud DELETE /api/organizations/:organization/archive",
        "http self-host PUT /api/organizations/:organization/archive",
        "http self-host DELETE /api/organizations/:organization/archive",
      ],
    },
  },
} as const satisfies TestFile;

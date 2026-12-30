import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-removed-organization-seats",
  kind: "invariant",
  tests: {
    "nothing-is-sent": {
      title:
        "no seat count is sent or recorded for a removed organization, even one removed while its billing is read",
      invariant: "removed-organization-changes-no-seats",
    },
  },
} as const satisfies TestFile;

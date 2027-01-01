import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-admin-audit",
  kind: "invariant",
  tests: {
    "every-refusal-recorded-once": {
      title:
        "every request that an admin route refuses leaves one audit record with the route's name from the fixed list and the caller's id, if they are signed in, and any other path is recorded as other",
      invariant: "cloud-refused-admin-requests-are-audited",
    },
    "changes-name-their-target": {
      title: "an operator's admin change leaves one audit record that names the person it changed",
      invariant: "cloud-admin-changes-are-audited",
    },
  },
} as const satisfies TestFile;

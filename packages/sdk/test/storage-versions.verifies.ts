import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-storage-versions",
  kind: "invariant",
  tests: {
    "index-only-changes-no-tables": {
      title: "an index-only storage version keeps its predecessor's tables, or is refused",
      invariant: "index-only-storage-versions-change-no-tables",
    },
    "upgrades-drop-app-records-and-profile-triggers": {
      title:
        "storage upgraded from any shipped version, or created fresh, has no executor_app_records table and no profile insert triggers or their functions",
      invariant: "storage-has-no-app-records-or-profile-triggers",
    },
  },
} as const satisfies TestFile;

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
    "upgrades-drop-legacy-tables-keep-retired-columns": {
      title:
        "storage upgraded from any shipped version, or created fresh, has no installation, profile copy or old OAuth client table and none of their indexes, while an upgraded database keeps the retired installation, profile and provider columns",
      invariant: "storage-drops-legacy-tables-and-keeps-retired-columns",
    },
  },
} as const satisfies TestFile;

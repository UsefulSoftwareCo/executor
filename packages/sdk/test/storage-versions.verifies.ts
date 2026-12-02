import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-storage-versions",
  kind: "invariant",
  tests: {
    "index-only-changes-no-tables": {
      title: "an index-only storage version keeps its predecessor's tables, or is refused",
      invariant: "index-only-storage-versions-change-no-tables",
    },
  },
} as const satisfies TestFile;

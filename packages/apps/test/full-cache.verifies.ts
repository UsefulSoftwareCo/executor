import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-full-cache",
  kind: "invariant",
  tests: {
    "evicted-catalogs-load-again": {
      title:
        "a catalog that a full cache removed in part answers every list, summary and tool lookup by loading again, also when it was refreshed long after its parts were written",
      invariant: "app-cache-evicted-catalogs-load-again",
    },
  },
} as const satisfies TestFile;

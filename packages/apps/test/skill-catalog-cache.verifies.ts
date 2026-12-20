import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-skill-catalog-cache",
  kind: "invariant",
  tests: {
    "oversized-entry": {
      title: "a skill larger than one cache entry survives a fresh cache reread",
      invariant: "apps-skill-catalog-cache-oversized-entry",
    },
    "oversized-batch": {
      title: "a skill larger than one cache read batch survives a fresh cache reread",
      invariant: "apps-skill-catalog-cache-oversized-batch",
    },
  },
} as const satisfies TestFile;

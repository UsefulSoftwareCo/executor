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
    "superseded-revisions": {
      title: "a catalog refreshed many times keeps two revisions in the cache, not one per refresh",
      invariant: "apps-skill-catalog-cache-superseded-revisions",
    },
    "failed-publish": {
      title: "a refresh that fails while writing leaves the published catalog readable",
      invariant: "apps-skill-catalog-cache-failed-publish",
    },
  },
} as const satisfies TestFile;

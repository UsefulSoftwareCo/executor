import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-shared-skill-loads",
  kind: "invariant",
  tests: {
    "overlapping-reads-share-one-load": {
      title:
        "overlapping reads of one app version's skills load them from the app once, and each reader passes its own access check before it gets anything",
      invariant: "skill-loads-shared-per-version-and-checked-per-reader",
    },
    "a-lost-first-load-strands-nobody": {
      title:
        "when the first of several overlapping skill reads fails, is cancelled or never ends, or the app's data changes meanwhile, the others still get their own answer and no load is left behind",
      invariant: "lost-shared-skill-load-strands-nobody",
    },
  },
} as const satisfies TestFile;

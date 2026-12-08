import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-gate-overlays",
  kind: "invariant",
  tests: {
    "overlay-until-landed": {
      title:
        "a base overlay is laid only while journeys run and the base lacks the commit that landed it",
      invariant: "gate-base-overlay-until-landed",
    },
  },
} as const satisfies TestFile;

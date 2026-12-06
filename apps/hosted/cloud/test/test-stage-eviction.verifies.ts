import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-test-stage-eviction",
  kind: "invariant",
  tests: {
    "only-evictable-stages-oldest-first": {
      title:
        "a deploy that would go past the test stage limit evicts only temporary stages and this repository's own PR previews, oldest first and no more than it needs, and never the stage being deployed",
      invariant: "cloud-test-stage-eviction-takes-only-evictable-stages",
    },
  },
} as const satisfies TestFile;

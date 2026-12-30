import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-cache-prefetch",
  kind: "invariant",
  tests: {
    "multi-key-read-and-acquire-linearizable": {
      title:
        "cache prefetch serves multi-key reads and fresh acquires, invalidates on mutations/misses, and caps hints",
      invariant: "cache-prefetch-session-linearizable",
    },
  },
} as const satisfies TestFile;

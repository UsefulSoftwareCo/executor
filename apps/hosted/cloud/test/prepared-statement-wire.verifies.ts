import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-prepared-statement-wire",
  kind: "invariant",
  tests: {
    "pooler-safe-messages": {
      title:
        "a prepared connection never sends a named statement with more than 64 KB of parameters, or a Close message",
      invariant: "prepared-statements-send-what-hyperdrive-accepts",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-api-key-hash",
  kind: "invariant",
  tests: {
    "matches-better-auth": {
      title: "an API key hashes to the bytes Better Auth's api-key plugin stores for it",
      invariant: "api-key-hash-matches-better-auth",
    },
  },
} as const satisfies TestFile;

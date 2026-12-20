import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-proof-store-failures",
  kind: "invariant",
  tests: {
    "a-file-upload-retries-only-a-transient-answer": {
      title:
        "a proof file's upload is sent again only after a 5xx, a 429 or no answer, at most three times, and a refusal ends it at once",
      invariant: "proof-file-upload-retries-only-a-transient-answer",
    },
    "a-store-failure-names-its-request": {
      title:
        "a request the store fails returns a request id, and the store logs that id with the operation, the file and the cause, never the bundle's token",
      invariant: "proof-store-failure-names-its-request",
    },
  },
} as const satisfies TestFile;

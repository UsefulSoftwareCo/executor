import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-unread-upload",
  kind: "invariant",
  tests: {
    "refusal-reaches-a-client-that-sends-first": {
      title:
        "on Bun, which the packaged Local runs on, a client that sends its whole upload before it reads is told with 413 that it is too large, and its connection is not cut first",
      invariant: "local-refusal-reaches-a-client-that-sends-first",
    },
    "refused-upload-does-not-hold-its-connection": {
      title:
        "on Bun, which the packaged Local runs on, a client that goes on sending slowly after it was refused as too large soon loses its connection",
      invariant: "local-refused-upload-does-not-hold-its-connection",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-published-guide-copies",
  kind: "invariant",
  tests: {
    "whole-again-within-the-hour": {
      title:
        "a kept copy of Executor's guides that got one file from a server with other text is whole again within the hour, after a change and after its undo",
      invariant: "published-guide-copies-renew",
    },
    "failed-renewal-keeps-the-whole-copy": {
      title:
        "a guide that can't be loaded completely replaces nothing: the kept copy stays whole and the next read loads it again",
      invariant: "published-guide-copies-stay-whole",
    },
  },
} as const satisfies TestFile;

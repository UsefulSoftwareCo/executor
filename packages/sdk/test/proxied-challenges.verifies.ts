import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-proxied-challenges",
  kind: "invariant",
  tests: {
    "whole-or-absent": {
      title:
        "an app reads a service's WWW-Authenticate values as sent up to 8,192 characters together, and none of them beyond that",
      invariant: "proxied-challenge-is-whole-or-absent",
    },
  },
} as const satisfies TestFile;

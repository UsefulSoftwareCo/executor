import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-public-ports",
  kind: "invariant",
  tests: {
    "recorded-head-merges": {
      title:
        "an open pull request merges at its head when a port records that head, and is left alone when none does or it is not open",
      invariant: "public-export-merges-a-ported-head",
    },
    "moved-offers-only-ported-heads": {
      title:
        "a pull request that moved on offers the heads its own ports record, newest first, and never its unported head",
      invariant: "public-export-leaves-unported-commits-out",
    },
  },
} as const satisfies TestFile;

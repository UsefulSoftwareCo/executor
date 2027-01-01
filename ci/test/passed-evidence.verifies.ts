import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-passed-evidence",
  kind: "invariant",
  tests: {
    "passed-round-proof-is-the-same": {
      title:
        "the proof built from what a passed round sends equals the one built from all its evidence, except for traces left out on purpose",
      invariant: "proof-passed-round-sends-what-it-reads",
    },
    "lost-trace-is-still-missing": {
      title:
        "a trace that was never recorded or was lost on the way reads as missing evidence, never as left out on purpose",
      invariant: "proof-lost-trace-stays-missing",
    },
    "failed-round-sends-everything": {
      title:
        "only a round whose every journey passed sends less; any other round uploads its whole folder for seven days",
      invariant: "gate-failed-round-keeps-all-evidence",
    },
  },
} as const satisfies TestFile;

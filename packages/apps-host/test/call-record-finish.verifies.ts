import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-call-record-finish",
  kind: "invariant",
  tests: {
    "finish-matches-a-rewrite": {
      title:
        "finishing a call leaves every column of every row as writing the whole row again does, for three outcomes, with and without an approval, after its usage, a CPU stop, a close, an undelivered answer, a sweep, a restart or a removal",
      invariant: "apps-host-finish-matches-rewrite",
    },
    "finish-writes-two-rows": {
      title: "finishing a call writes at most two rows, whatever its outcome",
      invariant: "apps-host-finish-writes-two-rows",
    },
    "finish-restores-a-removed-call": {
      title:
        "a call that a sweep closed as unknown and the size limit then removed is recorded whole when it finishes",
      invariant: "apps-host-finish-restores-removed-call",
    },
  },
} as const satisfies TestFile;

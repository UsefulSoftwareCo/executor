import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-probe-answers",
  kind: "invariant",
  tests: {
    "unanswered-probe-keeps-the-copy": {
      title:
        "a probe the copy does not answer, with its challenge not arriving, is recorded as inconclusive even when the copy can no longer send, and the copy is neither replaced nor marked refused; the next call runs on the same copy",
      invariant: "apps-copy-inconclusive-probe-keeps-copy",
    },
    "forged-probe-answer-does-not-keep-a-refused-copy": {
      title:
        "a copy whose code answers the probe without sending the request, after the platform stopped letting it send, is still found refused, because only a new request carrying the host's challenge counts as arrived, and is replaced",
      invariant: "apps-copy-probe-needs-an-arrived-request",
    },
  },
} as const satisfies TestFile;

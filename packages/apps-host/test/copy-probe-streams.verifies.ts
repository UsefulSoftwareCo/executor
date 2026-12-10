import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-probe-streams",
  kind: "invariant",
  tests: {
    "short-call-swallowing-a-refusal-replaces-the-copy": {
      title:
        "a copy the platform refuses, whose short calls swallow the refused fetches, is probed once such a call ends, found refused and replaced; the next call runs on a new copy",
      invariant: "apps-copy-short-calls-swallowing-refusals-replaced",
    },
    "cut-off-call-gets-a-retryable-budget-stop": {
      title:
        "calls cut off because their copy was replaced for its outbound requests end with the retryable SubrequestBudget platform stop, both before the app sent its headers and in the cut frame while its body streamed, and their rows say why",
      invariant: "apps-copy-budget-cut-off-is-retryable-stop",
    },
    "silent-open-stream-on-a-refused-copy-is-replaced": {
      title:
        "a call held open with nothing due on a copy the platform has stopped letting send, after the call swallowed the refused fetches, is found silent by the host's alarm, challenged, found refused and replaced, ending the stream with the retryable SubrequestBudget stop long before it would end",
      invariant: "apps-copy-silent-open-call-probed",
    },
    "silent-open-stream-on-a-healthy-copy-is-kept": {
      title:
        "a call held open with nothing due on a copy that can still send is probed while it is silent, each probe arriving and each further apart than the last, and the stream ends on its own without being cut off",
      invariant: "apps-copy-silent-open-call-probes-bounded",
    },
  },
} as const satisfies TestFile;

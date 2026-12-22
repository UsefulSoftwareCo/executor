import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-renewal-crash",
  kind: "invariant",
  tests: {
    "renewed-sign-in-survives": {
      title:
        "a sign-in renewed by a process that is killed before saving it still works in the next process",
      invariant: "oauth-renewal-survives-process-death",
    },
    "repeated-tokens-ask-again": {
      title:
        "a rejected sign-in asks the service again even when it repeats its tokens and an earlier answer was never dropped",
      invariant: "oauth-renewal-answer-used-once",
    },
    "late-settle-keeps-newer-answer": {
      title: "dropping an earlier renewal's answer late leaves a newer one in place",
      invariant: "oauth-renewal-drop-names-its-answer",
    },
    "answer-does-not-wait-for-relay-storage": {
      title: "a renewal is saved even when the relay never finishes keeping its answer",
      invariant: "oauth-renewal-answer-returned-at-once",
    },
    "relay-away-renews-directly": {
      title: "a renewal is sent directly, within seconds, when the relay is unreachable or stalled",
      invariant: "oauth-renewal-works-without-relay",
    },
    "unknown-outcome-is-not-sent-again": {
      title:
        "a renewal whose outcome is unknown sends its refresh token no second time and recovers the answer once the relay is back",
      invariant: "oauth-renewal-unknown-outcome-waits",
    },
    "relay-off-renews-as-before": {
      title: "with the relay off, a renewal goes straight to the service and never calls the relay",
      invariant: "oauth-renewal-relay-off-is-direct",
    },
    "direct-fallback-is-not-marked-relayed": {
      title:
        "a process killed while renewing directly, with the relay away, leaves a grant the next process renews directly",
      invariant: "oauth-renewal-direct-claim-is-ordinary",
    },
  },
} as const satisfies TestFile;

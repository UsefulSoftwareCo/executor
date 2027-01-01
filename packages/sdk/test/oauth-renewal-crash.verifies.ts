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
    "expired-answer-is-renewed-again": {
      title:
        "a renewed sign-in that is found only after its access token expired is renewed once more, with its new refresh token",
      invariant: "oauth-renewal-expired-answer-renews-again",
    },
    "large-answer-survives": {
      title:
        "a renewed sign-in survives a killed process even when the service's answer is so large that the relay keeps it in several parts",
      invariant: "oauth-renewal-large-answer-survives",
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
    "stalled-answer-ends": {
      title:
        "a renewal whose service stops partway through its answer ends, and the next one asks the service again",
      invariant: "oauth-renewal-stalled-answer-ends",
    },
    "answered-relay-holds-no-timer": {
      title:
        "once the service has answered, the relay holds no timer, and a restarted relay still has the answer",
      invariant: "oauth-renewal-answered-relay-rests",
    },
    "failed-relay-holds-no-timer": {
      title:
        "once a service has hung up on a renewal, before or partway through its answer, the relay holds no timer and the next renewal asks the service again",
      invariant: "oauth-renewal-failed-relay-rests",
    },
    "slowly-stored-answer-survives": {
      title:
        "an answer still being stored after its caller left, when idle objects are dropped, is replayed to the next renewal, which does not ask the service again",
      invariant: "oauth-renewal-slowly-stored-answer-survives",
    },
  },
} as const satisfies TestFile;

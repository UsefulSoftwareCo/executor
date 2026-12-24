import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-account-call-burst",
  kind: "invariant",
  tests: {
    "one-app-queues-behind-itself": {
      title:
        "an app that asks for several hundred tokens and account lists at once reaches the host with only a few at a time, gets every answer, and another app's request is answered while the burst still waits",
      invariant: "apps-host-account-calls-bounded-per-app",
    },
    "a-check-ends-with-the-check": {
      title:
        "a token an account check asked for, still waiting in line when the check ends, reaches the host without the check's leave to use a refused credential",
      invariant: "apps-host-account-check-leave-ends-with-check",
    },
    "line-numbers-reach-the-trace": {
      title:
        "each account request leaves one span with its app, its operation and how it fared in line, and a missing or malformed report changes nothing but those numbers",
      invariant: "apps-host-account-line-traced",
    },
    "places-come-back": {
      title:
        "a place is freed once however often its holder leaves, a holder that never leaves loses it after the hold time, and a request that waits too long is told so without taking one",
      invariant: "apps-host-account-call-places-come-back",
    },
  },
} as const satisfies TestFile;

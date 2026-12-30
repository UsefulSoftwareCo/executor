import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-operator-sessions",
  kind: "invariant",
  tests: {
    "follow-the-operator-role": {
      title:
        "an operator can visit an account and return, and their access is rechecked on every session lookup",
      invariant: "operator-sessions-recheck-the-operator",
    },
    "are-read-only": {
      title:
        "an operator session can only read an account's sign-in settings, which the account's own session can change",
      invariant: "operator-sessions-are-read-only",
    },
    "are-off-on-self-host": {
      title:
        "self-host has no operator sessions or admin routes, and owners and members work as usual",
      invariant: "self-host-has-no-operator-sessions",
    },
    "need-a-readable-operator": {
      title: "an operator session needs its operator to be readable, and other sessions do not",
      invariant: "operator-sessions-need-their-operator",
    },
  },
} as const satisfies TestFile;

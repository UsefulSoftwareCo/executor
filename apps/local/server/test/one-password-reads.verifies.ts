import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-one-password-reads",
  kind: "invariant",
  tests: {
    "every-waiting-call-is-answered": {
      title:
        "a call whose value a service refused, and one that comes after it, are both answered when the same item is already being read",
      invariant: "one-password-answers-every-waiting-call",
    },
    "a-refused-value-is-not-served-again": {
      title:
        "after a service refused a value and the person declined to have it read again, the next call fails too instead of getting the refused value",
      invariant: "one-password-drops-a-refused-value",
    },
    "an-older-read-brings-no-refused-value-back": {
      title:
        "a read that began before a service refused the value, and ends after it, does not make the refused value available to the next call",
      invariant: "one-password-older-reads-bring-no-refused-value-back",
    },
  },
} as const satisfies TestFile;

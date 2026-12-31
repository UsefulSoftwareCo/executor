import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-program-accounts",
  kind: "invariant",
  tests: {
    "other-accounts-are-refused": {
      title:
        "on a pinned connection, a call to an app with a stored version runs nothing if it would use other accounts than the program's first call to it",
      invariant: "programs-keep-the-accounts-of-their-first-call",
    },
    "the-same-accounts-go-on": {
      title:
        "a program goes on when its app keeps its accounts: another pin or link changes, the account signs in again, its token is renewed, or the app is deployed or renamed",
      invariant: "programs-go-on-with-the-same-accounts",
    },
    "calls-side-by-side-use-one-set": {
      title:
        "calls that a program starts at the same time never run with two sets of accounts, whenever the accounts change",
      invariant: "calls-side-by-side-use-one-set-of-accounts",
    },
    "a-call-request-uses-one-set": {
      title:
        "the calls of one `call` request to an app never run with two sets of accounts, whenever the accounts change",
      invariant: "call-requests-use-one-set-of-accounts",
    },
    "a-refusal-keeps-the-first-accounts": {
      title:
        "a refused call is refused again when it is repeated, and runs once the program's first accounts are back",
      invariant: "refused-calls-leave-the-programs-accounts",
    },
    "a-pinned-call-binds-the-rest": {
      title:
        "a program that called an app under a pin keeps the app's accounts after the pin is removed",
      invariant: "one-pinned-call-binds-the-program",
    },
    "without-pins-each-call-uses-what-is-linked": {
      title: "a program on a connection without pins uses the accounts linked at each call",
      invariant: "unpinned-programs-use-the-linked-accounts",
    },
    "programs-of-a-session-stay-apart": {
      title: "a program uses the accounts linked now while an earlier one of its session waits",
      invariant: "each-program-has-its-own-accounts",
    },
    "a-refusal-asks-for-what-is-left": {
      title:
        "a refusal names the calls that ran and asks for what is left, not for the whole program again",
      invariant: "account-refusals-do-not-ask-for-a-rerun",
    },
    "new-format-apps-keep-the-allowed-accounts": {
      title:
        "a program's next call to a new-format app runs nothing once the connection allows other accounts for it, or the same ones in another order",
      invariant: "programs-keep-a-new-format-apps-pins",
    },
    "whatever-changes-one-set-of-accounts": {
      title:
        "whatever happens to pins, links and deployments, each call runs with the accounts chosen then or is refused, and only when they are not the program's first",
      invariant: "programs-are-refused-only-for-other-accounts",
    },
  },
} as const satisfies TestFile;

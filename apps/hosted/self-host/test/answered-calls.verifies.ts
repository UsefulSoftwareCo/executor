import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-answered-calls",
  kind: "invariant",
  tests: {
    "an-approved-call-runs": {
      title:
        "on a pinned connection, an approved call to a new-format app runs with the account it was asked for",
      invariant: "approved-new-format-calls-run-under-pins",
    },
    "an-answered-question-goes-on": {
      title:
        "on a pinned connection, a new-format app's call goes on with the same account once its question is answered",
      invariant: "answered-new-format-questions-go-on-under-pins",
    },
    "an-approved-calls-question-goes-on": {
      title:
        "on a connection with automatic approvals, a question from a new-format app's tool that makes changes is answered like any other, also after a restart, and runs nothing once the connection allows another account",
      invariant: "approved-calls-questions-go-on",
    },
    "changed-pins-are-refused": {
      title:
        "a new-format app's call that waited runs nothing once the connection allows other accounts, or the same ones in another order",
      invariant: "answered-calls-keep-their-pins",
    },
    "a-restart-keeps-the-order-of-the-pins": {
      title:
        "a question answered after a restart runs nothing once the connection lists its accounts in another order",
      invariant: "restarts-keep-the-order-of-pins",
    },
    "changed-links-are-refused": {
      title:
        "a new-format app's call that waited runs nothing once another account would take the place of the one it was asked for",
      invariant: "answered-calls-keep-their-linked-accounts",
    },
    "the-page-offers-only-what-can-run": {
      title:
        "the approval page stops offering a new-format app's request while the connection or its links have changed, and offers it again when they are back",
      invariant: "approval-pages-offer-only-what-can-run",
    },
    "lost-access-runs-nothing": {
      title:
        "a new-format app's call that waited runs nothing for a person who lost the app or left the organization",
      invariant: "answered-calls-check-access-again",
    },
    "other-calls-stay-as-they-were": {
      title:
        "without pins, an answered call uses what is linked then, and a pinned call to an app with a stored version keeps its account",
      invariant: "answered-calls-without-pins-use-the-linked-accounts",
    },
    "whatever-changes-the-same-account-or-none": {
      title:
        "whatever happens to pins and links while a new-format app's call waits, it runs with the account it was asked for or not at all",
      invariant: "answered-calls-run-only-as-asked",
    },
  },
} as const satisfies TestFile;

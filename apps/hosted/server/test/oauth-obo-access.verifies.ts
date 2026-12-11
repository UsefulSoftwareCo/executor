import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-oauth-obo-access",
  kind: "invariant",
  tests: {
    "cross-user-subject-account-refused": {
      title:
        "a member cannot exchange another member's account, fill an app-wide requirement from a subject account, or bind a subject account without a browser session",
      invariant: "hosted-obo-subject-account-isolation",
    },
    "organization-client-saved-once-for-members": {
      title:
        "a client an administrator saves once connects a member's own On-Behalf-Of account without the member holding its secret, and a client outside the member's audience does not",
      invariant: "hosted-obo-organization-client-for-members",
    },
    "reconnect-offers-no-cycle": {
      title:
        "a member reconnecting an account is offered only their own accounts whose subject accounts never lead back to it",
      invariant: "hosted-obo-reconnect-offers-no-cycle",
    },
    "user-removal-removes-dependents-first": {
      title:
        "removing a member's personal accounts removes each exchanging account before its subject account, in whatever order they are listed",
      invariant: "hosted-obo-user-removal-order",
    },
  },
} as const satisfies TestFile;

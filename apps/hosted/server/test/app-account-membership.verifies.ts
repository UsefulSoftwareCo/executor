import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-account-membership",
  kind: "invariant",
  tests: {
    "served-while-its-owner-is-a-member": {
      title:
        "an account a member linked for everyone is handed to the app, and named to it, while that member belongs to the organization, and again if they rejoin",
      invariant: "apps-host-app-account-follows-its-owners-membership",
    },
    "other-accounts-are-unaffected": {
      title:
        "when one of an app's several accounts is not served, the app still gets the accounts other members linked, and an app on a one-person host gets every account",
      invariant: "apps-host-app-account-of-another-member-is-served",
    },
    "credential-is-read-only-for-members": {
      title:
        "a failed account check or a deploy that asks for more access reads the credentials of the accounts members linked, and of no other",
      invariant: "apps-host-app-account-credential-is-read-only-for-members",
    },
    "unread-membership-is-unavailable": {
      title:
        "when membership cannot be read, an app asking for its account is told to try again, never that no account is linked",
      invariant: "apps-host-app-account-unread-membership-is-unavailable",
    },
  },
} as const satisfies TestFile;

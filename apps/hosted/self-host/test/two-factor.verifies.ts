import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-two-factor",
  kind: "invariant",
  tests: {
    "a-code-follows-the-password": {
      title:
        "someone with an authenticator app gets a session from a code, not from their password",
      invariant: "self-host-password-alone-does-not-pass-two-factor",
    },
    "a-backup-code-works-once": {
      title: "a backup code signs in once, and turning the app off stops asking for codes",
      invariant: "self-host-backup-codes-sign-in-once",
    },
    "an-invitation-does-not-skip-the-code": {
      title: "accepting an invitation with a password gives no session to someone with the app",
      invariant: "self-host-invitations-do-not-skip-two-factor",
    },
  },
} as const satisfies TestFile;

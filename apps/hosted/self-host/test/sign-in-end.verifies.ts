import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-sign-in-end",
  kind: "invariant",
  tests: {
    "outlasts-an-expired-sign-in": {
      title:
        "access a client can renew works for its full hour although the browser sign-in that approved it expires first",
      invariant: "hosted-access-outlasts-an-expired-sign-in",
    },
    "early-renewal-makes-no-burst": {
      title:
        "a client that renews 60 seconds or 5 minutes early keeps working past the end of the sign-in and renews once an hour",
      invariant: "hosted-early-renewal-makes-no-burst",
    },
    "every-ending-still-cancels": {
      title:
        "signing out, signing out everywhere, removing the member or account, revoking and cutting the sign-in short each end access that outlasts an expired sign-in",
      invariant: "hosted-endings-cancel-outlasting-access",
    },
  },
} as const satisfies TestFile;

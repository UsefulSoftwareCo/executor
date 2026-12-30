import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-sign-in-end",
  kind: "invariant",
  tests: {
    "outlasts-an-expired-sign-in": {
      title:
        "on Cloud, access a client can renew works for its full hour although the browser sign-in that approved it expires first",
      invariant: "cloud-access-outlasts-an-expired-sign-in",
    },
    "every-ending-still-cancels": {
      title:
        "on Cloud, signing out, signing out everywhere, removing the member or account, revoking and cutting the sign-in short each end access that outlasts an expired sign-in",
      invariant: "cloud-endings-cancel-outlasting-access",
    },
  },
} as const satisfies TestFile;

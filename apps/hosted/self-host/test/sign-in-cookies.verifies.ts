import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-sign-in-cookies",
  kind: "invariant",
  tests: {
    "belong-to-one-host": {
      title:
        "over HTTPS every sign-in cookie belongs to exactly the dashboard's host, and over HTTP it keeps its plain name",
      invariant: "self-host-sign-in-cookies-belong-to-one-host",
    },
    "read-by-exact-name": {
      title:
        "the dashboard reads its sign-in cookie by its exact name, among any other cookies, and takes no other name for it",
      invariant: "self-host-sign-in-cookies-read-by-exact-name",
    },
  },
} as const satisfies TestFile;

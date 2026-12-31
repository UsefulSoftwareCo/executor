import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-missing-account",
  kind: "invariant",
  tests: {
    "an-app-out-of-reach-is-never-named": {
      title:
        "an app without a linked account that the caller may not use, or that the connection leaves out, is answered like an app that does not exist by search, describe, call and a program",
      invariant: "missing-account-notices-stay-within-reach",
    },
    "many-unlinked-apps-stay-quiet": {
      title:
        "a search names at most three apps that need an account, only ones whose name best matches it, keeps the other apps' results, and sends one statement more only when it names one",
      invariant: "missing-account-notices-stay-few",
    },
  },
} as const satisfies TestFile;

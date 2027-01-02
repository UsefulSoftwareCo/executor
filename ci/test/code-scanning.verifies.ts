import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-code-scanning",
  kind: "invariant",
  tests: {
    "a-new-serious-problem-is-red": {
      title:
        "a scan of a pull request is red for each problem of severity high, critical or error that main doesn't have, on any page of the list, and names it in one line; it is green for milder ones, ones main has too and ones of another language",
      invariant: "code-scanning-stops-a-new-serious-problem",
    },
    "an-unconfirmed-scan-is-red": {
      title:
        "a scan is red when GitHub didn't confirm its results, filed them elsewhere, has newer ones or can't be read, and waits while GitHub still processes them",
      invariant: "code-scanning-judges-only-confirmed-results",
    },
    "only-an-unread-change-leaves-languages-out": {
      title:
        "only a change whose every file is of a type the other scans don't read gets TypeScript alone; any other change, and one with nothing to compare with, gets every language",
      invariant: "code-scanning-leaves-out-only-unread-changes",
    },
    "a-language-scanned-before-is-scanned-again": {
      title:
        "a push to a pull request gets every language unless the state before it is known to have had TypeScript alone, so once the other languages were needed they are scanned until the end, whichever runs were cancelled in between",
      invariant: "code-scanning-clears-a-removed-problem",
    },
  },
} as const satisfies TestFile;

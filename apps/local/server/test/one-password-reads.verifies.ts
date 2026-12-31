import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-one-password-reads",
  kind: "invariant",
  tests: {
    "every-waiting-call-is-answered": {
      title:
        "a call whose value a service refused, and one that comes after it, are both answered when the same item is already being read",
      invariant: "one-password-answers-every-waiting-call",
    },
    "a-refused-value-is-not-served-again": {
      title:
        "after a service refused a value and the person declined to have it read again, the next call fails too instead of getting the refused value",
      invariant: "one-password-drops-a-refused-value",
    },
    "an-older-read-brings-no-refused-value-back": {
      title:
        "a read that began before a service refused the value, and ends after it, does not make the refused value available to the next call",
      invariant: "one-password-older-reads-bring-no-refused-value-back",
    },
    "a-page-has-no-served-app-listed-again": {
      title:
        "a page has the app host keep an app's tool list as it is when one of the app's accounts, its own or the person's, has its key in 1Password or cannot be looked up",
      invariant: "one-password-pages-keep-listings-as-they-are",
    },
    "a-page-knows-every-account-that-may-ask": {
      title:
        "a page tells apart keys that are in 1Password, keys that are not, and keys whose place it could not look up, and says so on the last",
      invariant: "one-password-pages-know-what-may-ask",
    },
    "an-app-page-checks-no-key-it-could-not-look-up": {
      title:
        "when looking up where one key is kept fails once, the page of an app that runs on the app host checks nothing by itself and says so on that account, and the next time it shows the page as usual",
      invariant: "one-password-app-pages-ask-nothing-after-a-failed-lookup",
    },
    "a-spoiled-key-stops-no-other-check": {
      title:
        "beside an account whose key cannot be decrypted, the page of an app that runs on the app host still checks the app's other accounts, and a person can have each one checked",
      invariant: "one-password-app-pages-check-beside-a-spoiled-key",
    },
    "an-app-page-without-1password-is-itself-again": {
      title:
        "without any key in 1Password, a lookup that failed once changes one showing of an app's accounts, and the next one checks them all again",
      invariant: "one-password-app-pages-recover-without-1password",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-app-redirect-error",
  kind: "invariant",
  tests: {
    "redirect-ends-the-request": {
      title:
        'an app\'s request with redirect: "error" ends in an error when the service redirects it, and the address the service named is never contacted',
      invariant: "app-redirect-error-contacts-no-second-address",
    },
    "answers-arrive": {
      title:
        'an app\'s request with redirect: "error" reaches the service once and gives the app its answer when there is no redirect',
      invariant: "app-redirect-error-answers-arrive",
    },
    "other-modes-unchanged": {
      title:
        "an app's request that asks to follow redirects or to get them as the answer does so in every form it can be written in, and requests keep their constructor",
      invariant: "app-redirect-other-modes-unchanged",
    },
  },
} as const satisfies TestFile;

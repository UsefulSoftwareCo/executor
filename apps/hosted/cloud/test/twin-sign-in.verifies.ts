import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-twin-sign-in",
  kind: "invariant",
  tests: {
    "front-answers-sign-in-requests": {
      title:
        "Api answers every SSO, passkey, sign-out and social callback request itself, also when it names an organization the Apps V2 twin serves, since the twin is built without the libraries they need",
      invariant: "cloud-sign-in-requests-stay-on-the-front",
    },
  },
} as const satisfies TestFile;

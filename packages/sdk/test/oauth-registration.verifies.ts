import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-registration",
  kind: "invariant",
  tests: {
    "secretless-registration": {
      title:
        "A registration that issues no secret and names no method is a public client only when nothing required a secret",
      invariant: "secretless-registration-is-public-client",
    },
  },
} as const satisfies TestFile;

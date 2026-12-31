import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-service-errors",
  kind: "invariant",
  tests: {
    "signed-tokens-replaced": {
      title:
        "A service's words about a refused renewal keep everything but the signed tokens it repeats",
      invariant: "service-sign-in-errors-replace-signed-tokens",
    },
  },
} as const satisfies TestFile;

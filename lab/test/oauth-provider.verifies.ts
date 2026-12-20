import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-oauth-provider",
  kind: "invariant",
  tests: {
    "refuses-what-a-provider-refuses": {
      title:
        "with the client lab registers, the OAuth provider stand-in refuses an unregistered redirect, a wrong secret and a reused code, and its record keeps each refusal",
      invariant: "oauth-stand-in-refuses-what-a-provider-refuses",
    },
  },
} as const satisfies TestFile;

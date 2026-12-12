import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-okta-provider",
  kind: "invariant",
  tests: {
    "exchanges-only-what-okta-exchanges": {
      title:
        "the Okta stand-in returns an ID token from every refresh, exchanges one for an ID-JAG only for the client it was issued to, and its record keeps each refusal",
      invariant: "okta-stand-in-exchanges-only-what-okta-exchanges",
    },
  },
} as const satisfies TestFile;

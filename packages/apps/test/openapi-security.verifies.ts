import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-security",
  kind: "invariant",
  tests: {
    "http-scheme-any-case": {
      title:
        "an OpenAPI HTTP security scheme written Bearer or Basic, in any case, is imported and sent with the account's credential",
      invariant: "openapi-http-scheme-any-case",
    },
    "account-credential-over-empty-alternative": {
      title:
        "an operation whose security also allows no credentials is called with the account's credential, wherever the empty alternative is listed",
      invariant: "openapi-account-credential-over-empty-alternative",
    },
    "no-account-calls-anonymously": {
      title:
        "without an account, an operation whose security allows no credentials is listed and called with none",
      invariant: "openapi-empty-alternative-calls-without-account",
    },
  },
} as const satisfies TestFile;

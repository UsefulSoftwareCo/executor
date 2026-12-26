import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-redirects",
  kind: "invariant",
  tests: {
    "credential-stays-with-its-origin": {
      title:
        "an OpenAPI call follows a redirect and answers with where it leads, keeping the account's credential on its own origin and sending another origin the exact address with no credential",
      invariant: "openapi-call-follows-redirects-without-credential",
    },
    "unsafe-redirect-not-followed": {
      title:
        "an OpenAPI call fails, sending nothing further, at a redirect that would carry an account secret or the request body to another origin, that is not http or https, or that exceeds the redirect limit",
      invariant: "openapi-call-refuses-unsafe-redirects",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-source",
  kind: "invariant",
  tests: {
    redirects: {
      title:
        "OpenAPI discovery follows at most three same-origin redirects and releases each redirect body",
      invariant: "openapi-document-redirects",
    },
    destination: {
      title:
        "A moved OpenAPI document changes the relative API server even when its text is unchanged",
      invariant: "openapi-document-destination",
    },
    diagnostics: {
      title:
        "OpenAPI source download errors identify the origin and HTTP status without exposing private content",
      invariant: "openapi-document-diagnostics",
    },
  },
} as const satisfies TestFile;

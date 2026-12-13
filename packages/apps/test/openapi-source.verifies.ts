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
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-import",
  kind: "invariant",
  tests: {
    "callable-operations": {
      title:
        "OpenAPI import explains unsendable operations and preserves the exact requests of callable GET and HEAD tools",
      invariant: "openapi-import-callable-operations",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-form-values",
  kind: "invariant",
  tests: {
    "strings-sent-as-given": {
      title:
        "an OpenAPI tool sends a string in a URL-encoded or multipart form exactly as given, alone or in a list, even when it reads as a number or other JSON",
      invariant: "openapi-form-strings-sent-as-given",
    },
  },
} as const satisfies TestFile;

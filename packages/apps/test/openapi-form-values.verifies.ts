import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-form-values",
  kind: "invariant",
  tests: {
    "strings-sent-as-given": {
      title:
        "an OpenAPI tool sends a string in a URL-encoded or multipart form exactly as given, alone or in a list, even when it reads as a number or other JSON, unless the field declares allowReserved",
      invariant: "openapi-form-strings-sent-as-given",
    },
    "other-values-unchanged": {
      title:
        "a form keeps how it sends plain text, numbers, booleans, null, lists, objects and a file next to them",
      invariant: "openapi-form-other-values-unchanged",
    },
    "json-list-stays-a-list": {
      title:
        "a list or object in a form field that declares application/json and no style is sent as its JSON text, a list of one number included",
      invariant: "openapi-json-form-field-sent-as-json",
    },
    "file-lists-sent-as-files": {
      title:
        "each item of a list of files in a multipart form is sent as its own file, with the bytes its base64 stands for",
      invariant: "openapi-form-file-list-sent-as-files",
    },
  },
} as const satisfies TestFile;

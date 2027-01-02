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
    "list-items-sent-as-fields": {
      title:
        "each item of a list of plain values in an OpenAPI 3 form is sent as its own field with the list's name",
      invariant: "openapi-form-list-items-sent-as-fields",
    },
    "swagger-2-list-stays-joined": {
      title:
        "a Swagger 2 form list with no collectionFormat is still sent as one comma-separated field",
      invariant: "openapi-swagger-2-form-list-comma-separated",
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
  },
} as const satisfies TestFile;

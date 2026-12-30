import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-query",
  kind: "invariant",
  tests: {
    "query-sent-as-serialized": {
      title:
        "an OpenAPI tool sends each query parameter as its style serializes it: unexploded lists joined by a bare comma, exploded lists as repeated keys, %20 for a space, and reserved characters kept for allowReserved",
      invariant: "openapi-query-sent-as-serialized",
    },
    "reserved-hash-refused": {
      title: "an allowReserved query value containing # is refused before any request is sent",
      invariant: "openapi-query-reserved-hash-refused",
    },
  },
} as const satisfies TestFile;

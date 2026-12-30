import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-overlaps",
  kind: "invariant",
  tests: {
    "any-match-sent": {
      title:
        "a request value that one or more oneOf alternatives accept is sent as given, and one that none accepts is refused with the closest alternative's problems",
      invariant: "openapi-overlapping-alternatives-sent",
    },
    "exact-match-kept": {
      title:
        "a request value that exact oneOf accepts is still sent when a not or an if condition holds the alternatives",
      invariant: "openapi-exact-alternatives-still-sent",
    },
  },
} as const satisfies TestFile;

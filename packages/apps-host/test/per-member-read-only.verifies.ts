import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-per-member-read-only",
  kind: "invariant",
  tests: {
    "read-only-kind-kept-without-a-lifetime": {
      title:
        "a member's call to a read-only tool of an app whose tools/list needs a member is still answered read-only once the stored listing is older than its freshness, when the server gave the listing no lifetime",
      invariant: "apps-host-per-member-read-only-tool-keeps-its-kind",
    },
    "bounded-listing-loses-its-kind-when-stale": {
      title:
        "the same call is answered as a mutation once a listing the server bounded is older than its lifetime",
      invariant: "apps-host-per-member-bounded-listing-loses-its-kind",
    },
  },
} as const satisfies TestFile;

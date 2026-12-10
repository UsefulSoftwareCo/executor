import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-public-listing",
  kind: "invariant",
  tests: {
    "routes-resolve-and-canonicalize": {
      title:
        "short, @-prefixed, mixed-case, legacy /apps, and custom-domain listing URLs resolve to the published app, redirect non-canonical page URLs, and never advertise /explore/detail",
      invariant: "cloud-public-listing-routes-resolve-and-canonicalize",
    },
  },
} as const satisfies TestFile;

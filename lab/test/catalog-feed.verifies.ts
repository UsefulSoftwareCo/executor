import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-catalog-feed",
  kind: "invariant",
  tests: {
    "speaks-the-product-feed": {
      title:
        "the stand-in catalog serves exactly the apps it was given, in the product's version 1 feed, and only to reads",
      invariant: "catalog-stand-in-speaks-the-product-feed",
    },
  },
} as const satisfies TestFile;

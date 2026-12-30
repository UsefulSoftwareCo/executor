import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-listing-icon-inputs",
  kind: "invariant",
  tests: {
    "only-listing-words-are-ignored": {
      title:
        "two sources declare the same icons when they differ only in the root README.md, package.json's name, description and executor.title, package.json key order or ui/public/ files, and not when any code file, another package.json field or another executor field differs",
      invariant: "listing-icon-inputs-ignore-only-listing-words",
    },
  },
} as const satisfies TestFile;

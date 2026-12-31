import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "desktop-older-data-page",
  kind: "invariant",
  tests: {
    "offers-the-guide-and-no-reset": {
      title: "the page for older data links the guide and offers no reset",
      invariant: "desktop-offers-no-reset-for-older-data",
    },
  },
} as const satisfies TestFile;

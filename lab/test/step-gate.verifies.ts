import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "step-gate",
  kind: "invariant",
  tests: {
    "acts-on-a-settled-page": {
      title:
        "a browser act or read on the product's page acts only once the page has settled, a step declared as acting while loading acts at once and is recorded with its reason, a page that is not the product's is not waited for, and only a wait that found the page unsettled is recorded",
      invariant: "browser-step-acts-on-a-settled-page",
    },
  },
} as const satisfies TestFile;

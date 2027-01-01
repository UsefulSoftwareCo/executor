import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-sign-in-address",
  kind: "invariant",
  tests: {
    "leads-only-to-the-configured-origin": {
      title:
        "the sign-in page's link leads to the same page at the configured origin, whatever address the page was opened at, and is absent there",
      invariant: "self-host-sign-in-link-stays-on-configured-origin",
    },
  },
} as const satisfies TestFile;

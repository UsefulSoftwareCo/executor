import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-translated-pages",
  kind: "invariant",
  tests: {
    "keep-working": {
      title:
        "a page that the browser translated keeps updating when its texts change, appear and go",
      invariant: "dashboard-translated-pages-keep-working",
    },
  },
} as const satisfies TestFile;

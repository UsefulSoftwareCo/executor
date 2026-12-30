import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-scheduled-run-pages",
  kind: "invariant",
  tests: {
    "pages-make-the-whole-history": {
      title:
        "following older from page to page lists every run the caller may see once, newest first, and only a page with more after it has older",
      invariant: "scheduled-run-pages-make-the-whole-history",
    },
  },
} as const satisfies TestFile;

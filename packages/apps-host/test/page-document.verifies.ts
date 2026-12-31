import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-page-document",
  kind: "invariant",
  tests: {
    "a-bare-document-is-completed": {
      title:
        "a page whose document is only its root and script is served with a doctype and a viewport, and an author's own viewport stays",
      invariant: "apps-host-completes-page-documents",
    },
  },
} as const satisfies TestFile;

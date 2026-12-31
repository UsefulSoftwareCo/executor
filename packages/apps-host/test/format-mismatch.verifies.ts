import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-format-mismatch",
  kind: "invariant",
  tests: {
    "reads-long-sources": {
      title:
        "the format of an app's code is found after hundreds of thousands of characters of blank or unfinished lines or export names, and a source over the limit or one that can't be read keeps the build's own error",
      invariant: "format-mismatch-reads-long-sources",
    },
    "reads-ordinary-imports": {
      title:
        "the format of an app's code is found however its imports and exports are written, and text that only quotes them says nothing",
      invariant: "format-mismatch-reads-ordinary-imports",
    },
  },
} as const satisfies TestFile;

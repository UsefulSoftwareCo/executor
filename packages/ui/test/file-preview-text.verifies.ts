import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-file-preview-text",
  kind: "invariant",
  tests: {
    "text-files-have-a-preview": {
      title: "every content type an agent reads as text has a preview",
      invariant: "file-preview-covers-text",
    },
    "json-formatting-keeps-tokens": {
      title: "formatting JSON changes only the space between its tokens",
      invariant: "file-preview-json-keeps-tokens",
    },
  },
} as const satisfies TestFile;

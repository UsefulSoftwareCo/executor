import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-surface-sites",
  kind: "invariant",
  tests: {
    "generated-docs-pages-listed-from-their-manifest": {
      title:
        "the docs surface lists each page the docs build writes once, from the manifest that names them, whether or not a build left copies in content/",
      invariant: "docs-surface-lists-generated-pages-from-their-manifest",
    },
  },
} as const satisfies TestFile;

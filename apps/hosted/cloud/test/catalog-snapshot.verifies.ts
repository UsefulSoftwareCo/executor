import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-catalog-snapshot",
  kind: "invariant",
  tests: {
    "large-files-are-whole": {
      title:
        "a catalog app with a binary file of 4, 8 or 14 MiB is read from its package, and by the host that adds it, with the same bytes on Node and on Bun",
      invariant: "cloud-catalog-apps-keep-large-files",
    },
  },
} as const satisfies TestFile;

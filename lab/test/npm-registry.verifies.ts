import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-npm-registry",
  kind: "invariant",
  tests: {
    "serves-only-its-package": {
      title:
        "the npm registry stand-in serves its one package's document and tarball with integrity that matches the bytes, and 404 for anything else",
      invariant: "npm-registry-stand-in-serves-only-its-package",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-package-imports",
  kind: "invariant",
  tests: {
    "browser-build-resolves-package-imports": {
      title:
        "the browser compiler resolves # imports from the nearest package manifest with the given conditions, matching exact and wildcard keys, taking the first target in an array or matching conditional branch, substituting wildcards, and refusing targets that escape the package, are missing, or come from an outer manifest",
      invariant: "sdk-browser-package-imports-resolve",
    },
  },
} as const satisfies TestFile;

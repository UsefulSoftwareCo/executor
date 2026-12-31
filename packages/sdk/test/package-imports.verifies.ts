import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-package-imports",
  kind: "invariant",
  tests: {
    "resolves-like-node": {
      title:
        "a # import resolves through the package.json nearest its importer as Node does: exact names, the most specific pattern, conditions in order, null and fallback arrays",
      invariant: "sdk-package-imports-follow-node",
    },
    "stays-in-the-package": {
      title:
        "a # import whose target or wildcard leaves its package, or names node_modules, a URL or another # name, is refused with the target it names",
      invariant: "sdk-package-imports-stay-in-the-package",
    },
    "refuses-only-imports-that-run": {
      title:
        "a build refuses a static # import with no target or a missing file, and leaves optional # imports and CSS url(#id) references as they were",
      invariant: "sdk-package-imports-leave-optional-imports",
    },
  },
} as const satisfies TestFile;

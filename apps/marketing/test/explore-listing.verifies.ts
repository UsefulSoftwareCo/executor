import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "marketing-explore-ranking",
  kind: "invariant",
  tests: {
    "flagship-community-then-templates": {
      title:
        "Explore orders Executor's apps with screenshots, then its other apps, then community apps and popular catalog templates, then the rest, whatever order the listings arrive in",
      invariant: "explore-ranking-flagship-community-then-templates",
    },
    "search-boosts-exact-names": {
      title:
        "a search lists exact title or name matches first, then prefix matches, then other matches, each by tier",
      invariant: "explore-search-boosts-exact-names",
    },
    "install-prompt-names-the-source": {
      title:
        "a catalog template's install prompt names apps.install with its entry and its catalog source, and a published app's names its package, version and page",
      invariant: "explore-install-prompt-names-the-source",
    },
  },
} as const satisfies TestFile;

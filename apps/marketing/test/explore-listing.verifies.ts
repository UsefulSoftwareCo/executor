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
    "publisher-routes-parse": {
      title:
        "a single-segment /explore or legacy /apps path names a publisher by its full handle, custom domain, or bare, @-prefixed or mixed-case executor.community slug, while reserved and malformed segments and the directory itself never do",
      invariant: "explore-publisher-routes-parse",
    },
    "publisher-listings-ranked": {
      title:
        "a publisher's profile lists only the listings named under its handle, in Explore's order and search, with a published app under the catalog's handle listed beside its templates",
      invariant: "explore-publisher-listings-ranked",
    },
  },
} as const satisfies TestFile;

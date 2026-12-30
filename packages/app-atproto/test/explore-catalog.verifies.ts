import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-atproto-explore-catalog",
  kind: "invariant",
  tests: {
    "templates-listed-once": {
      title:
        "Explore lists each catalog template once under @executor.executor.community with its catalog icon, README and source, a published app of the template's name or declared package replaces it in the list and in lookups, and an unreachable feed lists only published apps",
      invariant: "explore-catalog-templates-listed-once",
    },
    "readme-from-catalog-source": {
      title:
        "a catalog template's README is its source's top-level README.md served as cacheable markdown, empty without one, 404 for an entry the catalog does not list and 502 when the source cannot be read",
      invariant: "explore-catalog-readme-from-source",
    },
    "handle-lists-publisher": {
      title:
        "Explore asked for one handle, by its full, bare or @-prefixed mixed-case spelling, lists exactly the listings named under that handle, catalog templates included once and replaced by a published app of their name, and nothing for an unknown or invalid handle",
      invariant: "explore-handle-lists-publisher",
    },
  },
} as const satisfies TestFile;

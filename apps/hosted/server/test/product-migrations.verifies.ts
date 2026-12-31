import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-product-migrations",
  kind: "invariant",
  tests: {
    "numbers-have-no-gap": {
      title: "the hosted product's migrations are numbered from 1 without a gap or a repeat",
      invariant: "hosted-migration-numbers-have-no-gap",
    },
    "the-table-of-removed-apps-survives-a-revert": {
      title:
        "an earlier release starts on a database with the table of removed apps and keeps its rows, and the release that adds it starts on it again",
      invariant: "removed-apps-table-survives-a-revert",
    },
  },
} satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-catalog-revisions",
  kind: "invariant",
  tests: {
    bounded: {
      title: "refreshes retain at most two complete revisions of skills and paged tools",
      invariant: "apps-catalog-revisions-bounded",
    },
    failure: {
      title: "failed writes and publication leave the last skill catalog readable",
      invariant: "apps-catalog-revisions-failure",
    },
    reader: {
      title: "a reader overtaken by two publications reads a complete catalog",
      invariant: "apps-catalog-revisions-reader",
    },
    rollback: {
      title: "a delayed cleanup cannot delete a new publication of earlier content",
      invariant: "apps-catalog-revisions-rollback",
    },
  },
} as const satisfies TestFile;

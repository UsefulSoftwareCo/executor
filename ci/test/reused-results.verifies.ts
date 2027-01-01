import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-reused-results",
  kind: "invariant",
  tests: {
    "marked-checkouts-keep-results-local": {
      title:
        "a marked checkout keeps its builds and type checks local but can reuse its own and other checkouts' results",
      invariant: "reuse-only-here",
    },
    "only-an-unchanged-build-is-reused": {
      title:
        "a build made in one checkout is reused in another while everything it read is the same, and after a change of any kind the result is what a full build gives",
      invariant: "reused-result-equals-a-full-build",
    },
    "an-uncertain-build-is-not-kept": {
      title:
        "a build that failed or did not end, was overtaken by an edit, read a file outside the checkout, started another program or wrote an unknown file, or whose outputs another build replaced, is not kept, a damaged copy is not used, and CI always builds in full",
      invariant: "uncertain-result-is-never-reused",
    },
    "only-an-unchanged-typecheck-is-reused": {
      title:
        "a passing type check is reused while nothing it reads changed, and an error that comes from a changed, new or removed file, the settings or a dependency's types is reported",
      invariant: "reused-typecheck-equals-a-full-one",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-unsure-deploys",
  kind: "invariant",
  tests: {
    "an-unfinished-deploy-is-checked-first": {
      title:
        "a deploy that Executor could not complete normally says to check what it did, is not marked as safe to repeat, and says that the new version may be live",
      invariant: "unfinished-deploys-checked-first",
    },
    "a-failed-build-does-not-promise-no-change": {
      title:
        "the API's description of a failed build does not promise that no app was made and no version changed",
      invariant: "failed-build-description-promises-nothing",
    },
  },
} as const satisfies TestFile;

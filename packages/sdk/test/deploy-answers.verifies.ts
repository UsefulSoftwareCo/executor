import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-deploy-answers",
  kind: "invariant",
  tests: {
    "a-refused-deploy-changed-nothing": {
      title:
        "a deploy the product's API refused before it saved anything is answered as having changed nothing when it ran through the installed version of the Executor app, and only then",
      invariant: "refused-deploys-only-from-the-supplied-app",
    },
    "an-unanswered-deploy-stays-unknown": {
      title:
        "a deploy whose answer never arrived, whose migration failed or whose server failed keeps the warning that it may have changed data",
      invariant: "unanswered-deploys-may-have-changed-data",
    },
  },
} as const satisfies TestFile;

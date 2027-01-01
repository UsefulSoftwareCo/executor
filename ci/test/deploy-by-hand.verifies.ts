import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-deploy-by-hand",
  kind: "invariant",
  tests: {
    "deploys-again": {
      title:
        "a deploy workflow started by hand deploys the commit that is already live again, and one that a push started leaves it",
      invariant: "deploy-by-hand-deploys-the-live-commit-again",
    },
    "names-the-start": {
      title:
        "every Worker of a deploy started by hand reports that start, and later deploys keep it for a Worker they leave alone",
      invariant: "deploy-by-hand-reaches-every-worker",
    },
    "waits-for-the-start": {
      title:
        "a deploy started by hand waits until its own start answers, although the same commit was live before",
      invariant: "deploy-by-hand-waits-for-its-own-start",
    },
  },
} satisfies TestFile;

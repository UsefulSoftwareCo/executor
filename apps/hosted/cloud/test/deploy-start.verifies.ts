import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-deploy-start",
  kind: "invariant",
  tests: {
    "every-bundled-worker-carries-it": {
      title:
        "In the production stack every Worker of the deploy bundles, and no other, carries the start of a deploy that somebody started by hand, so that Alchemy uploads each one again",
      invariant: "cloud-deploy-start-reaches-every-bundled-worker",
    },
  },
} as const satisfies TestFile;

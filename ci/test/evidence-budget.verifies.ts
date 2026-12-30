import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-evidence-budget",
  kind: "invariant",
  tests: {
    "bundle-fits-its-budget-least-useful-first": {
      title:
        "a run's evidence fits the bundle's budget by leaving out whole files, the traces and videos of journeys that passed unchanged first, and never a failed or changed journey's screenshots or any transcript",
      invariant: "proof-bundle-fits-its-budget",
    },
  },
} as const satisfies TestFile;

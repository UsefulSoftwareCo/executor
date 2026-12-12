import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-data-steps-through",
  kind: "invariant",
  tests: {
    "each-worker-applies-through-the-named-step": {
      title:
        "Api and the Apps V2 twin each apply every data step they list up to the one CLOUD_DATA_STEPS_APPLY_THROUGH names, and Api, which lists no apps host contract rebuild, still applies the steps before it when that rebuild is named",
      invariant: "cloud-data-steps-apply-through-on-each-worker",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-organization-removal",
  kind: "invariant",
  tests: {
    "webhooks-removed-by-hand-count-as-finished": {
      title:
        "removing an organization finishes whichever of its webhooks have to be removed by hand, and its preview counts every webhook that is not stopped",
      invariant: "organization-removal-finishes-with-webhooks-removed-by-hand",
    },
    "an-operator-can-have-nothing-sent": {
      title:
        "a removal an operator starts with send-nothing erases what is stored and sends no request to a connected service, also when it is started again",
      invariant: "organization-removal-can-send-nothing",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-budget-stop-not-resent",
  kind: "invariant",
  tests: {
    "budget-stop-after-headers-is-not-resent": {
      title:
        "a read-only tool call whose app copy is let go for its outbound requests after the app sent its headers reaches the app once: the gateway reports the retryable SubrequestBudget stop the body carried rather than treating the missing answer as lost and sending the call again",
      invariant: "apps-gateway-budget-stop-not-resent",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-multi-account-oauth-isolation",
  kind: "invariant",
  tests: {
    "many-slot-isolates-expired-account": {
      title:
        "in a many-account slot, one account whose OAuth sign-in expired or failed renewal is reported as degraded while healthy accounts still resolve and check as partial, whereas a single-account slot or a many-account slot with zero healthy accounts still fails",
      invariant: "many-account-slot-isolates-oauth-failure",
    },
  },
} as const satisfies TestFile;

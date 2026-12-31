import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-connection-approval",
  kind: "invariant",
  tests: {
    "earlier-sign-ins-are-refused": {
      title:
        "a client signed in with another setting is refused once its connection requires browser approval",
      invariant: "connection-approval-limits-earlier-sign-ins",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-connection-approval",
  kind: "invariant",
  tests: {
    "sign-ins-need-the-connections-approval": {
      title:
        "a browser or device sign-in through a connection that requires browser approval is refused with any other setting, and other connections keep every setting",
      invariant: "connection-approval-limits-sign-ins",
    },
    "kept-from-creation": {
      title:
        "a connection's approval requirement is set only when it is created, and an ordinary connection stores and shows none",
      invariant: "connection-approval-fixed-at-creation",
    },
  },
} as const satisfies TestFile;

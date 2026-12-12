import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-report-check",
  kind: "invariant",
  tests: {
    "well-formed-reports-are-kept": {
      title:
        "a report of the contract's shape is kept field for field, and a field the contract does not have is not",
      invariant: "apps-host-report-kept-when-well-formed",
    },
    "malformed-reports-are-refused-whole": {
      title:
        "a report with any field of the wrong type, out of range or past its bound is refused whole, so the host keeps nothing an app's code sent that is not of the contract's shape",
      invariant: "apps-host-report-refused-when-malformed",
    },
  },
} as const satisfies TestFile;

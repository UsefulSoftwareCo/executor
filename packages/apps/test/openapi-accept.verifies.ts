import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-accept",
  kind: "invariant",
  tests: {
    "one-answer-type": {
      title:
        "a call whose caller names no media type asks for one: the first JSON success type, else the first declared, so GitHub's getCommit asks for the commit rather than its diff",
      invariant: "openapi-call-asks-for-one-answer-type",
    },
    "declared-accept-sent": {
      title:
        "a value for a declared Accept header parameter, in any case, is the whole Accept header the call sends, so Tailscale's policy file can be read as HuJSON",
      invariant: "openapi-call-sends-declared-accept",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-client-left",
  kind: "invariant",
  tests: {
    "a-half-sent-request-goes-no-further": {
      title:
        "a request whose client leaves before sending all of it never reaches the session and is traced as 499, while complete requests are answered and a session's failure is still a 500 error",
      invariant: "cloud-mcp-half-sent-requests-stop-at-the-gateway",
    },
    "only-the-client-leaving-is-499": {
      title:
        "a request whose client leaves while the session works is traced as 499, while any failure of the session stays an error, whether or not the client is still there",
      invariant: "cloud-mcp-session-failures-stay-errors",
    },
  },
} as const satisfies TestFile;

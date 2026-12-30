import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "telemetry-invocation-fetch-query",
  kind: "invariant",
  tests: {
    "query-sent-as-written": {
      title:
        "a tool's fetch sends its URL's path and query to the upstream exactly as written, with repeated keys, empty values, pre-encoded triples, a bare ? and any body",
      invariant: "invocation-fetch-query-sent-as-written",
    },
  },
} as const satisfies TestFile;

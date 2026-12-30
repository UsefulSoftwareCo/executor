import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-registry-proxy",
  kind: "invariant",
  tests: {
    "a-dropped-answer-fails-one-request": {
      title:
        "a package registry connection that drops partway through an answer fails that one request, and the proxy goes on answering",
      invariant: "apps-host-registry-drop-fails-one-request",
    },
  },
} as const satisfies TestFile;

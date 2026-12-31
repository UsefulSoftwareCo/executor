import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-secure-app-addresses",
  kind: "invariant",
  tests: {
    "plain-http-goes-to-https-first": {
      title:
        "a plain HTTP request to an app address is sent to the same host and path on HTTPS without running the handler, while HTTPS requests and local HTTP bases reach it",
      invariant: "cloud-plain-http-app-requests-skip-the-database",
    },
  },
} as const satisfies TestFile;

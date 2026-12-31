import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-proxied-redirects",
  kind: "invariant",
  tests: {
    "credential-address": {
      title:
        "a credential the proxy placed stays with the hosts its provider declares in any part of a redirect's address",
      invariant: "proxied-credential-stays-with-declared-hosts",
    },
    "other-redirects": {
      title:
        "a service's other redirects reach the app as they are, a signed address on another host and a path on the service's own host included",
      invariant: "proxied-redirect-passes-unchanged",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-provider-hosts",
  kind: "invariant",
  tests: {
    "a-refused-address-says-what-to-use": {
      title:
        "an IP address in a provider's hosts is refused with what to write instead, and for a private one with what this Executor lets apps reach",
      invariant: "apps-host-says-what-to-write-instead-of-an-address",
    },
    "host-names-stay-accepted": {
      title:
        "host names, wildcards and ports are accepted as before, and this computer's own address only where the host accepts it",
      invariant: "apps-host-accepts-host-names",
    },
  },
} as const satisfies TestFile;

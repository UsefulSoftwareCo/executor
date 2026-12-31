import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-host-ports",
  kind: "invariant",
  tests: {
    "a-host-without-its-port-is-named": {
      title:
        "an address in the app's code whose host a provider lists without the port is named with the provider and the entry to add, and an address that is listed, has no port or belongs to no provider is not",
      invariant: "apps-host-names-a-host-without-its-port",
    },
    "many-addresses-stay-one-answer": {
      title:
        "with thousands of such addresses, the first five are named and the rest counted, and neither a long hosts list nor a long file or provider name is repeated in full",
      invariant: "apps-host-limits-host-port-messages",
    },
    "the-comparison-has-a-limit": {
      title:
        "past 100 hosts, with a host of extreme length, past 500 different addresses or 5,000 in all, the check stops and says nothing more, and up to there it still speaks",
      invariant: "apps-host-limits-the-host-port-check",
    },
    "a-failure-says-nothing": {
      title: "when the check itself fails, it says nothing and the deploy's answer stands",
      invariant: "apps-host-host-port-check-fails-no-deploy",
    },
  },
} as const satisfies TestFile;

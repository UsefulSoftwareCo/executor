import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-private-addresses",
  kind: "invariant",
  tests: {
    "a-call-says-what-would-allow-it": {
      title:
        "an app reaches an address its Executor allows, over plain http too, and a refused call names the exact entry an administrator adds and nothing else the Executor allows",
      invariant: "apps-host-refused-address-says-what-allows-it",
    },
    "a-refused-address-is-named-at-deploy": {
      title:
        "a private address in the app's code or in a provider's hosts is named at deploy with the entry to add, or with the word that no setting allows it, and an allowed or public one is not",
      invariant: "apps-host-names-a-refused-address",
    },
    "placeholders-say-nothing": {
      title:
        "comments, tests, pages, the base of a new URL and a bare name without a port are not taken for a service, and an app without a private address asks nothing",
      invariant: "apps-host-takes-no-placeholder-for-an-address",
    },
    "many-addresses-stay-one-answer": {
      title: "of many refused addresses, five are named and the rest counted",
      invariant: "apps-host-limits-refused-address-messages",
    },
    "a-failure-says-nothing": {
      title: "when the check cannot ask or breaks, it says nothing and the deploy's answer stands",
      invariant: "apps-host-address-check-fails-no-deploy",
    },
  },
} as const satisfies TestFile;

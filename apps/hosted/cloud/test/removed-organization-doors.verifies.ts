import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-removed-organization-doors",
  kind: "invariant",
  tests: {
    "nothing-is-received": {
      title:
        "a removed organization's webhooks and relayed events are refused before their body is read",
      invariant: "removed-organization-receives-nothing",
    },
    "no-saved-delivery-is-sent": {
      title: "a delivery saved before its organization was removed is not sent to the app later",
      invariant: "removed-organization-gets-no-saved-delivery",
    },
    "no-sign-in-completes": {
      title: "a removed organization's app addresses complete no sign-in",
      invariant: "removed-organization-admits-no-sign-in",
    },
    "no-address-names-an-app": {
      title: "a removed organization's app addresses, old and new, name no app",
      invariant: "removed-organization-addresses-name-no-app",
    },
  },
} as const satisfies TestFile;

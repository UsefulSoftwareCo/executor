import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-client-addresses",
  kind: "invariant",
  tests: {
    "saved-client-stays-at-its-address": {
      title:
        "an app that names a service's issuer with a token address the service does not publish asks for a client of its own, and picking one saved for the service names both addresses",
      invariant: "oauth-client-used-only-at-its-address",
    },
    "setup-names-the-service": {
      title:
        "the setup of an app that signs in at an address its named service does not publish gives both, and names no other service when the address is published",
      invariant: "oauth-setup-names-the-service-of-unused-clients",
    },
    "client-for-that-address-signs-in": {
      title:
        "a client entered for such an app signs in at its token address and is kept on reconnects, and is not offered to the service's own apps",
      invariant: "oauth-client-kept-for-its-address",
    },
    "published-address-keeps-the-client": {
      title:
        "an app that names the addresses the service publishes, itself or in a metadata document of its own, signs in with the owner's client for that service",
      invariant: "oauth-published-address-is-the-service",
    },
    "registration-serves-its-connection": {
      title:
        "a client registered at an address the service does not publish signs in for its connection alone and is not stored for the owner's other apps",
      invariant: "oauth-unconfirmed-registration-is-not-shared",
    },
    "same-address-reconnects": {
      title:
        "an account keeps its entered or registered client, its callback and later edits of that client when it reconnects after the service starts or stops publishing its token address, and asks for a client once the app names another address",
      invariant: "oauth-reconnect-keeps-the-client-at-its-address",
    },
    "unavailable-service-is-tried-again": {
      title:
        "while a service's metadata answers 503 or cannot be reached, signing in through such an app says to try again instead of asking for a client, and works once the service answers",
      invariant: "oauth-unavailable-metadata-is-not-a-missing-client",
    },
  },
} as const satisfies TestFile;

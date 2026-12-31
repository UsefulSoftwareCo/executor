import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-old-client-reconnect",
  kind: "invariant",
  tests: {
    "registered-client-is-replaced": {
      title:
        "reconnecting an account whose client Executor registered at the host's previous callback, recorded since as entered by a person, registers a client at the current callback, so the service accepts the sign-in, also after the service changed what it advertises; the old client stays stored for its other accounts",
      invariant: "oauth-reconnect-replaces-registered-client",
    },
    "entered-client-is-kept": {
      title:
        "reconnecting an account whose client a person entered before the host's callback moved keeps that client, never registers another, and sends the previous callback the client allows, also after the service changed what it advertises; one whose details the person has edited since is kept as edited",
      invariant: "oauth-reconnect-keeps-entered-client",
    },
    "current-clients-are-unchanged": {
      title:
        "reconnecting an account connected at the current callback keeps the same client and callback, whether Executor registered it or a person entered it, also when the grant predates recording its callback",
      invariant: "oauth-reconnect-keeps-current-client",
    },
    "no-registration-keeps-the-client": {
      title:
        "where the service no longer registers clients, reconnecting an account whose old client Executor registered keeps that client at the previous callback it was registered at",
      invariant: "oauth-reconnect-without-registration-keeps-client",
    },
    "unknown-callback-is-reported": {
      title:
        "when nothing stored says whether an old client allows the current callback or who made it, its reconnect keeps the client and the setup check for that account reports callbackUnknown; it does not for an old client whose callback or registration is known, or for a newer client",
      invariant: "oauth-reconnect-reports-unknown-callback",
    },
  },
} as const satisfies TestFile;

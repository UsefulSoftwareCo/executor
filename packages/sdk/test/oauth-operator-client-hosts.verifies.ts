import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-operator-client-hosts",
  kind: "invariant",
  tests: {
    "unreachable-app-asks-for-a-client": {
      title:
        "signing in for an app whose declared hosts include none the operator's client reaches asks for the person's own client, which then signs in and is kept, also when reconnecting an account the operator's client signed in",
      invariant: "oauth-operator-client-reaches-the-app",
    },
    "unreachable-app-registers-none": {
      title:
        "signing in for an app the operator's client does not reach registers no client and stores none for the owner's other apps",
      invariant: "oauth-unreached-app-shares-no-client",
    },
    "other-scopes-register-as-before": {
      title:
        "signing in for an app the operator's client does not reach registers a client as before when it asks for scopes the operator's client does not offer",
      invariant: "oauth-app-hosts-matter-only-to-an-offered-client",
    },
    "refused-client-is-not-kept": {
      title:
        "reconnecting an account of an app the operator's client does not reach keeps a client Executor registered, and asks for the person's own once the service has refused that client for a day",
      invariant: "oauth-refused-client-is-not-kept",
    },
    "refused-client-is-tried-where-hosts-do-not-matter": {
      title:
        "reconnecting an account whose client the service has refused for a day signs in with it again when no other can be registered and the operator's client is not what the app's hosts rule out",
      invariant: "oauth-refused-client-is-tried-as-before",
    },
    "own-client-permissions-are-known": {
      title:
        "when the operator's client may ask for only some of a service's permissions, the sign-in setup names those a reconnect asks for, whichever client it uses, and those a client of the person's own would ask for",
      invariant: "oauth-setup-names-own-client-permissions",
    },
    "unrecorded-hosts-leave-the-client-open": {
      title:
        "when an account records no hosts, the sign-in setup says that it can't tell which client Executor will choose for a reconnect, wherever that could be another than the operator's, and still names a kept one",
      invariant: "oauth-setup-admits-an-unknown-client",
    },
    "refused-client-is-not-counted": {
      title:
        "the sign-in setup leaves out a client Executor registered once the service has refused it for a day, and names the operator's permissions that the reconnect then asks for",
      invariant: "oauth-setup-skips-a-refused-client",
    },
    "unlisted-client-is-counted-on-reconnect": {
      title:
        "the sign-in setup names the operator's client that an account signed in with, and its permissions, even when that client is no longer offered to new accounts",
      invariant: "oauth-setup-counts-the-accounts-operator-client",
    },
    "reachable-app-keeps-one-click": {
      title:
        "signing in for an app that declares a host the operator's client reaches, alone or beside others it does not, or that declares no host, uses the operator's client, also when reconnecting",
      invariant: "oauth-operator-client-offered-where-it-reaches",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-refused-renewals",
  kind: "invariant",
  tests: {
    "refused-for-a-day-pauses": {
      title:
        "after a day in which a service rejected an account's client or answered that its token address does not exist, a run says so without asking the service, one renewal is tried every six hours, and the first that succeeds restores the account with its saved sign-in",
      invariant: "oauth-refused-renewals-pause",
    },
    "passing-failures-never-pause": {
      title:
        "an account whose service is unavailable, limits requests or answers unreadably for more than a day is asked for at every run and never marked, and such a failure between refusals starts the day again",
      invariant: "oauth-passing-failures-never-pause-renewals",
    },
    "keys-kept-elsewhere-never-pause": {
      title:
        "beside an account that is paused after a day of refused renewals, one whose key is kept elsewhere is read at every run, through failures of its store and refusals of the same key, and uses a new key at once",
      invariant: "keys-kept-elsewhere-never-pause",
    },
    "working-token-is-kept": {
      title:
        "an account whose access token has not expired keeps running on it and stays connected while every renewal is refused for a day",
      invariant: "oauth-refused-renewals-keep-working-tokens",
    },
    "refused-client-is-replaced": {
      title:
        "reconnecting an account after its service refused the client for a day signs in with a newly registered client when Executor registered the old one, and with the same client when a person entered it",
      invariant: "oauth-reconnect-replaces-refused-client",
    },
    "shared-account-says-why": {
      title:
        "when a service has refused an account for a day and the app links it for everyone, a call says whether the service rejected the client or the token address is gone, and who can fix it",
      invariant: "oauth-refused-shared-account-says-why",
    },
  },
} as const satisfies TestFile;

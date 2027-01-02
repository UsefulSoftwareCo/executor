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
    "refused-token-asks-to-reconnect": {
      title:
        "after a day in which X refused an account's saved token, a run asks to reconnect the account, one renewal is tried every six hours, the first that succeeds restores the account with its saved sign-in, and a reconnect keeps the registered client",
      invariant: "oauth-refused-token-asks-to-reconnect",
    },
    "workflows-wait-for-a-kept-sign-in": {
      title:
        "a workflow run takes an account whose service has refused it for a day, with its saved sign-in kept, for one that may work again, and ends once the service says that the sign-in has ended, for a person's account and an app's",
      invariant: "workflow-run-waits-for-a-kept-sign-in",
    },
    "workflows-wait-for-a-missing-client": {
      title:
        "a workflow run waits for an account whose OAuth client the operator has removed for now, and ends when the sign-in has expired and can't be renewed",
      invariant: "workflow-run-waits-for-a-missing-client",
    },
    "briefly-refused-token-recovers": {
      title:
        "an account whose saved token X refuses for 15 minutes and then renews keeps working, is never marked, and a later refusal starts a new day",
      invariant: "oauth-briefly-refused-token-recovers",
    },
    "similar-refusals-never-pause": {
      title:
        "an account refused for more than a day with X's error code and other words, or with X's answer from another service, is asked for at every run and never marked",
      invariant: "oauth-similar-refusals-never-pause-renewals",
    },
    "passing-failures-never-pause": {
      title:
        "an account whose service is unavailable, limits requests or answers unreadably for more than a day is asked for at every run and never marked, and such a failure between refusals starts the day again",
      invariant: "oauth-passing-failures-never-pause-renewals",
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

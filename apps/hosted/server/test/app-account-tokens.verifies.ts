import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-account-tokens",
  kind: "invariant",
  tests: {
    "first-refusal-answers": {
      title:
        "an app's token request that would be refused for several reasons is answered with the first of them, in the order deployed, declared, linked, member, check, owner, and none of them but the last reads a credential",
      invariant: "app-token-first-refusal-answers",
    },
    "pins-choose-the-account": {
      title:
        "a call pinned to accounts gets the first pinned account its caller has linked, or none, and pins change nothing for another person's or the app's own account",
      invariant: "app-token-pins-choose-the-account",
    },
    "each-slot-gives-its-own-account": {
      title:
        "an app that declares several accounts gets, for each, the one linked under that name, and none where only the others are linked",
      invariant: "app-token-each-slot-gives-its-own-account",
    },
    "departed-member-gets-none": {
      title:
        "a person who left the organization gets no token from their personal link, and their unlink hook gets it for ten minutes only",
      invariant: "app-token-departed-member-gets-none",
    },
    "unlinked-account-serves-its-hook": {
      title:
        "an account being unlinked gives a token only to a request that names it while its unlink hook runs",
      invariant: "app-token-unlinked-account-serves-its-hook",
    },
    "rejected-account-needs-reconnection": {
      title:
        "an account whose credential the service rejected gives no token but to a check, until it is connected again",
      invariant: "app-token-rejected-account-needs-reconnection",
    },
    "retired-one-password-says-what-to-do": {
      title:
        "an account saved as a pointer to 1Password gives an app no token and says that Executor no longer supports it and to enter the key again",
      invariant: "app-token-retired-one-password-says-what-to-do",
    },
    "account-stays-with-its-owner": {
      title:
        "an account of another owner, or of another service than the app declares, is never handed to an app, linked or about to be",
      invariant: "app-token-account-stays-with-its-owner",
    },
    "link-checked-before-the-credential-is-read": {
      title:
        "an account unlinked after its token request began is refused before any statement reads its credential",
      invariant: "app-token-link-checked-before-the-credential-is-read",
    },
    "link-checked-before-the-sign-in-is-read": {
      title:
        "a signed-in account unlinked after its token request began is refused before any statement reads its credential or its refresh token",
      invariant: "app-token-link-checked-before-the-sign-in-is-read",
    },
    "unlinked-while-renewing": {
      title:
        "an account unlinked while its access token is being renewed gives no token, and the renewed sign-in is kept",
      invariant: "app-token-unlinked-while-renewing",
    },
    "unlinked-while-another-server-renews": {
      title:
        "an account unlinked while a server waits for another server to renew it gives no token from either",
      invariant: "app-token-unlinked-while-another-server-renews",
    },
    "late-claim-renews-nothing": {
      title:
        "a server that claims an expired account's renewal after another server has sent its refresh token does not send it again and answers with the renewed access token",
      invariant: "app-token-late-claim-renews-nothing",
    },
    "two-servers-renew-once": {
      title:
        "two servers asked for the same expired account at once spend one refresh token and both answer with the renewed access token",
      invariant: "app-token-two-servers-renew-once",
    },
    "account-and-service-in-one-read": {
      title:
        "an app's token request reads the account and the service it was connected to in one statement",
      invariant: "app-token-account-and-service-in-one-read",
    },
    "no-token-without-its-record": {
      title: "a token whose use could not be recorded is not released",
      invariant: "app-token-none-without-its-record",
    },
  },
} as const satisfies TestFile;

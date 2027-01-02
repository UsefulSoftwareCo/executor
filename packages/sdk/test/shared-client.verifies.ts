import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-shared-client",
  kind: "invariant",
  tests: {
    "asks-with-the-owner": {
      title:
        "a request with a token of the operator's own OAuth client is handed to the host's sender with the account's owner, and the host can answer it itself; a request of any other account is handed over without one, and the app never sees the owner",
      invariant: "shared-client-requests-can-be-withheld",
    },
    "apps-cannot-choose-the-owner": {
      title:
        "the owner named to the host is the one the account was sealed with: what an app adds to its request changes nothing, and a credential that was altered, sealed for another app or sealed with another key is refused before anything is asked or sent",
      invariant: "shared-client-owner-is-sealed",
    },
    "used-up-share-in-executors-words": {
      title:
        "a used-up YouTube share reaches the agent as Executor's own text, beside it only what any rate limit says, and a service that sends the same code with other words is shown as that service's error",
      invariant: "youtube-share-is-told-exactly",
    },
  },
} as const satisfies TestFile;

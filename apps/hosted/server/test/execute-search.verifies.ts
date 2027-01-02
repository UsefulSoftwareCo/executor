import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-execute-search",
  kind: "invariant",
  tests: {
    "reads-its-apps-together": {
      title:
        "a program's search over many apps sends no statement for each app, and finds the same tools as the search tool",
      invariant: "program-search-reads-its-apps-together",
    },
    "a-failed-shared-read-loses-no-app": {
      title:
        "when the read a program's search shares between its apps fails, the search still finds every app's tools",
      invariant: "program-search-survives-a-failed-shared-read",
    },
    "an-app-unshared-after-the-read-cannot-be-called": {
      title:
        "an app unshared after a program's search read who may use it cannot be called by that program, while an app still shared can",
      invariant: "program-calls-check-access-again",
    },
    "a-failing-app-holds-up-only-the-first-search": {
      title:
        "after a search waited for an app whose service is down, later searches name it unavailable in the same words without waiting, describe and call still ask the service, and a repaired app is found again",
      invariant: "a-failing-app-holds-up-only-the-first-search",
    },
    "a-new-sign-in-is-searched-at-once": {
      title:
        "after a service refused an account's sign-in, the next search after signing in again asks the service and finds the app",
      invariant: "a-new-sign-in-ends-a-remembered-refusal",
    },
    "answers-say-which-tools-only-read": {
      title:
        "the search tool, a program's search and describe say whether a tool only reads and whether that is confirmed, exactly as its app lists it",
      invariant: "search-and-describe-carry-the-tools-kind",
    },
  },
} as const satisfies TestFile;

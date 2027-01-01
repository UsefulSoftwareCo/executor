import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-served-apps",
  kind: "invariant",
  tests: {
    "lists-read-only-the-callers-apps": {
      title:
        "a list request shows the new-format apps its caller may use and asks the app host about no other app",
      invariant: "mcp-lists-read-only-the-callers-apps",
    },
    "no-new-format-apps-lists-no-apps": {
      title:
        "a list for an organization with no new-format app reads that once and never reads its app list",
      invariant: "mcp-lists-without-new-format-apps-read-once",
    },
    "a-first-deploy-shows-in-the-next-request": {
      title:
        "an organization's first new-format app shows in the next request after requests that found none",
      invariant: "mcp-first-new-format-app-shows-next-request",
    },
    "a-list-opens-no-other-app": {
      title:
        "after a list, the same request is refused an app its caller may not use as if it had not listed",
      invariant: "mcp-list-opens-no-other-app",
    },
    "a-failed-read-is-asked-again": {
      title:
        "a new-format app still shows when the read of what the app host serves failed or is still running earlier in the same request",
      invariant: "mcp-served-apps-failed-read-asked-again",
    },
    "a-failed-owner-read-is-asked-again": {
      title:
        "a failed read of an organization's new-format apps is asked again in the same request, and they show",
      invariant: "mcp-failed-owner-read-asked-again",
    },
    "the-apps-page-says-what-it-could-not-read": {
      title:
        "the Apps page's answer says when the app host could not be asked which apps it serves, and is unchanged when it could",
      invariant: "apps-page-says-deployments-unread",
    },
    "one-app-is-never-guessed-undeployed": {
      title:
        "showing one app fails when the app host could not be asked about it, and answers as usual once it can",
      invariant: "app-read-fails-when-deployment-unread",
    },
    "no-answer-calls-a-running-app-undeployed": {
      title:
        "asking for an app's page or tools never says that it is not deployed when the app host could not be asked about it",
      invariant: "app-answers-fail-when-deployment-unread",
    },
    "a-failed-read-stops-no-work": {
      title:
        "someone who may use an app can go on working with it when the app host could not be asked about it",
      invariant: "app-work-goes-on-when-deployment-unread",
    },
    "a-failed-read-stops-no-sign-in": {
      title:
        "someone coming back from signing in to an app still reaches what finishes the sign-in when the app host could not be asked about it",
      invariant: "app-sign-in-finishes-when-deployment-unread",
    },
    "a-page-says-to-try-again": {
      title:
        "an app's address asks a program to try again when the app host could not be asked, instead of refusing the app",
      invariant: "app-page-retries-when-deployment-unread",
    },
    "a-person-keeps-the-page-that-says-to-try-again": {
      title:
        "someone opening an app sees the usual page that says to try again when the app host could not be asked",
      invariant: "app-page-stays-readable-when-deployment-unread",
    },
  },
} as const satisfies TestFile;

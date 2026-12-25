import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-remembered-apps",
  kind: "invariant",
  tests: {
    "a-reused-slug-reaches-the-new-app": {
      title: "a call to a slug its app gave up reaches the app that has it now, or none",
      invariant: "remembered-app-slug-is-checked",
    },
    "lost-access-runs-nothing": {
      title:
        "a remembered app that was unshared or removed, or that the grant no longer covers, runs nothing and answers as the catalog does",
      invariant: "remembered-app-access-is-checked",
    },
    "new-format-apps-are-never-remembered": {
      title:
        "a new-format app is not remembered, and a call to it sends the statements it sends without a memory",
      invariant: "only-versioned-apps-are-remembered",
    },
    "a-hit-reads-only-its-batch": {
      title: "a call to a remembered app lists no apps and sends only the call's own statements",
      invariant: "remembered-app-calls-skip-the-catalog",
    },
    "grants-refuse-as-the-catalog-does": {
      title:
        "a grant for events alone, for reads or for one account refuses a remembered app's tools in the catalog's words",
      invariant: "remembered-apps-keep-grant-refusals",
    },
    "a-missing-tool-gets-the-same-suggestions": {
      title: "a tool a remembered app does not have gets the suggestions the catalog gives",
      invariant: "remembered-apps-keep-tool-suggestions",
    },
    "a-failed-read-keeps-the-app": {
      title: "a call whose reads fail runs nothing and leaves the app remembered",
      invariant: "failed-reads-keep-remembered-apps",
    },
    "an-outage-answers-as-the-catalog-does": {
      title:
        "when no app can be read, a client that remembers apps gets the catalog's answer, which advises a retry and lists no call",
      invariant: "remembered-apps-report-an-outage-as-the-catalog",
    },
    "a-finished-call-outlives-a-failed-listing": {
      title:
        "a call that finished keeps its result when a call beside it needs the app list and the list cannot be read",
      invariant: "finished-calls-outlive-a-failed-listing",
    },
    "a-running-call-outlives-a-failed-listing": {
      title:
        "a call still running finishes, once, when a call beside it needs the app list and the list cannot be read",
      invariant: "running-calls-outlive-a-failed-listing",
    },
    "a-program-that-wrote-is-not-told-to-retry": {
      title:
        "a program that already ran a tool is not told to retry when the app list then cannot be read",
      invariant: "programs-that-ran-a-tool-are-not-retried",
    },
    "a-left-group-runs-nothing": {
      title: "a remembered app shared with a group runs nothing for a person who left the group",
      invariant: "remembered-apps-check-group-membership",
    },
    "a-left-organization-runs-nothing": {
      title: "a remembered app runs nothing for a person who left the organization",
      invariant: "remembered-apps-check-organization-membership",
    },
    "a-remembered-sign-in-is-checked-too": {
      title:
        "a client whose sign-in is remembered too runs nothing once its token, its grant, the app or the slug is gone",
      invariant: "remembered-sign-ins-and-apps-are-both-checked",
    },
    "a-slug-listed-again-stays-remembered": {
      title: "a second call to a slug that changed hands keeps the app the first one found",
      invariant: "relisted-slugs-stay-remembered",
    },
    "answers-as-the-catalog-does": {
      title:
        "whatever happened to its apps and grant, a client that remembers apps gets the answers of one that does not",
      invariant: "remembered-apps-answer-as-the-catalog",
    },
  },
} as const satisfies TestFile;

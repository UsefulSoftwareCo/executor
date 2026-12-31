import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-all-tools-list",
  kind: "invariant",
  tests: {
    "slow-shared-read-hides-no-app": {
      title:
        "a shared read of the apps' state that takes longer than an app's wait costs an All tools list one wait and leaves out none of its apps, whichever kind of app comes first",
      invariant: "mcp-all-tools-list-survives-slow-shared-read",
    },
    "cold-apps-open-in-turn": {
      title:
        "an All tools list whose apps must be evaluated, two at a time, shows every app that opening them one by one shows",
      invariant: "mcp-all-tools-list-opens-in-turn",
    },
    "slow-reads-hide-nothing": {
      title:
        "an All tools list whose reads are slow or wait for a connection shows every tool that reading one app and 100 tools at a time shows",
      invariant: "mcp-all-tools-list-slow-reads-hide-nothing",
    },
    "full-page-waits-for-no-other-app": {
      title:
        "a page of an All tools list that is full is answered at once, whatever the apps after it would take to open or read",
      invariant: "mcp-all-tools-list-full-page-waits-for-nothing",
    },
    "large-schemas-read-in-turn": {
      title: "an All tools list never reads more large schemas ahead than fit in its page",
      invariant: "mcp-all-tools-list-large-schemas-bounded",
    },
    "pages-as-read-one-by-one": {
      title:
        "every page of an All tools list holds the tools, order and cursor that reading one app and 100 tools at a time gives",
      invariant: "mcp-all-tools-pages-as-read-one-by-one",
    },
    "reads-shared-and-bounded": {
      title:
        "an All tools list reads its apps' state in one batch and its tools two reads at a time, and reads little that its page does not show",
      invariant: "mcp-all-tools-list-reads-shared-and-bounded",
    },
    "failing-apps-are-loaded-live": {
      title:
        "an All tools list never asks for an app's remembered failure, so a client that keeps the list is not left without an app that works again",
      invariant: "mcp-all-tools-list-loads-failing-apps-live",
    },
  },
} as const satisfies TestFile;

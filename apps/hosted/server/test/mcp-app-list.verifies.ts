import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-mcp-app-list",
  kind: "invariant",
  tests: {
    "lists-read-no-requirements": {
      title:
        "MCP's tools, prompts and resources lists read which apps a caller has without reading what those apps require, and list apps with nothing deployed",
      invariant: "mcp-lists-read-no-requirements",
    },
    "accounts-as-one-app-at-a-time": {
      title:
        "listing accounts and searching give each app the accounts that reading that app alone does, for every kind of requirement and grant",
      invariant: "mcp-app-accounts-as-read-alone",
    },
    "all-tools-lists-follow-access": {
      title:
        "an All tools list never shows an app the caller may not use, and an app the caller loses between two lists is gone from the next one",
      invariant: "mcp-all-tools-lists-follow-access",
    },
    "each-version-has-its-own-requirements": {
      title:
        "a version activated while a request runs is never paired with another version's requirements, even when the request takes its access from another request",
      invariant: "mcp-requirements-by-version",
    },
    "a-lost-version-fails-only-its-app": {
      title:
        "an app whose version cannot be found or read fails, and is never shown as needing no accounts, while the caller's other apps still answer",
      invariant: "mcp-lost-version-fails-its-app",
    },
    "a-search-reads-requirements-once": {
      title: "a search over many apps reads what they all require in one statement",
      invariant: "mcp-search-one-requirements-read",
    },
    "the-owner-read-replaces-one": {
      title:
        "asking which new-format apps an organization has replaces a read for one that has some, and every other read for one that has none",
      invariant: "mcp-owner-read-replaces-one",
    },
    "only-new-format-apps-are-looked-up": {
      title:
        "a list or search looks up each of the caller's new-format apps once, and never an app with a version or with nothing deployed",
      invariant: "mcp-looks-up-only-new-format-apps",
    },
    "every-tool-mode-lists-the-same": {
      title:
        "asking for the organization's new-format apps first leaves every list the same, in every tool mode",
      invariant: "mcp-owner-read-same-lists",
    },
    "lists-naming-apps-read-both-at-once": {
      title:
        "a tools list that names the caller's apps asks for them before the read of the organization's new-format apps has ended",
      invariant: "mcp-lists-naming-apps-read-both-at-once",
    },
    "a-default-list-reads-no-apps": {
      title:
        "a tools list in the default tool mode sends one statement when the organization has no new-format app",
      invariant: "mcp-default-list-reads-no-apps",
    },
    "a-late-or-failed-owner-read-changes-no-list": {
      title:
        "a tools list names the same apps when the read of the organization's new-format apps fails or answers after the app list, and a late one costs one more statement",
      invariant: "mcp-late-owner-read-same-list",
    },
    "only-one-list-alone-starts-both": {
      title:
        "a batch, a tool call and a page read do not start the app list beside the read of the organization's new-format apps",
      invariant: "mcp-only-one-list-starts-both-reads",
    },
    "a-failed-app-list-leaves-the-rest": {
      title:
        "a tools list whose app list cannot be read still answers with the tools that belong to no app",
      invariant: "mcp-failed-app-list-leaves-the-rest",
    },
    "a-closed-connection-stops-the-list": {
      title:
        "closing the connection of a tools list that names apps stops the read it is waiting for at once",
      invariant: "mcp-closed-connection-stops-the-list",
    },
  },
} as const satisfies TestFile;

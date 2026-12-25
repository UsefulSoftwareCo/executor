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
    "every-tool-mode-lists-the-same": {
      title:
        "asking for the organization's new-format apps first leaves every list the same, in every tool mode",
      invariant: "mcp-owner-read-same-lists",
    },
  },
} as const satisfies TestFile;

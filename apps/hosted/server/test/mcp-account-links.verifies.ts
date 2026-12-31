import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-mcp-account-links",
  kind: "invariant",
  tests: {
    "lists-the-accounts-a-separate-read-would": {
      title:
        "an MCP request lists each app with the accounts that reading the caller's links on their own gives, whoever owns the linked accounts and whatever the grant allows",
      invariant: "mcp-accounts-as-linked",
    },
    "a-limited-grant-never-shows-another-account": {
      title:
        "a grant limited to one account lists only that account, even when the access answer came from another request, and no caller is given another's links",
      invariant: "mcp-shared-access-keeps-grant",
    },
    "a-call-uses-only-accounts-still-linked": {
      title:
        "an account unlinked after a request listed it is not used by that request's next tool call, which is refused when no other account is linked",
      invariant: "mcp-call-checks-links-again",
    },
    "accounts-are-listed-when-access-cannot-be-shared": {
      title:
        "when the combined access and links read fails, each app is still listed with the accounts its caller linked and the grant allows, and an app the caller lost is refused",
      invariant: "mcp-accounts-without-combined-read",
    },
    "a-search-reads-links-once": {
      title: "a search, and a program that searches, read the caller's linked accounts once",
      invariant: "mcp-search-one-links-read",
    },
  },
} as const satisfies TestFile;

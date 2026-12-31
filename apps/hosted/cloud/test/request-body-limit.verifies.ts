import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-request-body-limit",
  kind: "invariant",
  tests: {
    "mcp-gateway-stops-reading-at-the-limit": {
      title:
        "the MCP gateway refuses a request body past its limit as too large, without reading it whole",
      invariant: "cloud-mcp-request-body-read-is-bounded",
    },
    "large-body-read-ends-at-its-limit": {
      title:
        "a large body is read when it is under or at its limit and refused one byte over it, with or without a declared length",
      invariant: "cloud-large-body-read-ends-at-its-limit",
    },
    "slow-body-is-read-and-abandoned-with-its-caller": {
      title:
        "a body that arrives slowly is read whole, and its source is cancelled when the caller goes away",
      invariant: "cloud-slow-body-read-is-accepted-and-abandoned-with-its-caller",
    },
    "membership-forward-stops-reading-at-the-limit": {
      title:
        "the named-organisation decision on leave and remove-member fails on a body past its limit, without reading it whole",
      invariant: "cloud-membership-forward-body-read-is-bounded",
    },
    "membership-forward-answers-too-large": {
      title:
        "the named-organisation forward answers 413 to a leave or remove-member body past its limit, without reading it whole or running the handler",
      invariant: "cloud-membership-forward-refuses-an-oversized-body",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-quiet-streams",
  kind: "invariant",
  tests: {
    "the-client-stays-while-the-session-rests": {
      title:
        "in Cloudflare's runtime, a client that listens for changes keeps its stream, with keep-alives, after the session behind it is let go and after that session's server dies, while a call keeps its session",
      invariant: "cloud-mcp-listening-lets-the-session-rest",
    },
    "only-an-acknowledged-stream-stays": {
      title:
        "however the bytes are split, the MCP server's own acknowledgement is the last thing taken from a session and reaches the client whole, saying that nothing will be announced, and a listening stream that starts with anything else ends as the session ends it",
      invariant: "cloud-mcp-only-an-acknowledged-stream-stays",
    },
    "a-share-of-organizations-rests": {
      title:
        "for every share from 0 to 100, about that share of organizations is covered, for the named program and for all others, a larger share keeps the ones already covered, only listening streams are covered, no setting covers nobody, and a mistyped one is refused",
      invariant: "cloud-mcp-quiet-streams-by-share",
    },
    "a-huge-opening-passes": {
      title:
        "a listening stream whose first message is larger than 64 KiB reaches the client as the session sent it, and a smaller one is taken over, whatever pieces they arrive in and however much follows",
      invariant: "cloud-mcp-openings-are-bounded",
    },
  },
} as const satisfies TestFile;

import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-restarts",
  kind: "invariant",
  tests: {
    "say-what-happened": {
      title:
        "a request lost to a deploy, a memory reset or a session that goes away is answered with the reason and to check before running it again, one refused by an overloaded session with that nothing was done, and every other failure stays as it was",
      invariant: "cloud-mcp-restarts-say-what-happened",
    },
    "one-answer-per-request": {
      title:
        "wherever a stream breaks, each request gets exactly one answer: its own if the whole line passed, and otherwise one that says what happened",
      invariant: "cloud-mcp-restarts-answer-once",
    },
    "the-servers-own-answer-counts": {
      title:
        "the JSON that the MCP server writes for an answer is recognised as the answer to its request",
      invariant: "cloud-mcp-restarts-know-the-servers-answers",
    },
    "a-session-server-that-dies-says-so": {
      title:
        "in Cloudflare's runtime, every request a session server was answering when it died, waiting or half streamed, gets an answer that the connection was interrupted and to check before running the work again",
      invariant: "cloud-mcp-session-server-dies",
    },
    "an-opened-call-ends-as-what-happened": {
      title:
        "in Cloudflare's runtime, a call whose reply was already open is recorded with its method as cut off when its session server dies, as lost when the session is no longer active, and as left when the client leaves, and the first two are told to check before running the work again",
      invariant: "cloud-mcp-opened-call-ends-as-what-happened",
    },
  },
} as const satisfies TestFile;

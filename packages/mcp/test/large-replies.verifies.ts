import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-large-replies",
  kind: "invariant",
  tests: {
    "same-message-in-pieces": {
      title:
        "a large reply written in pieces is character for character the message it would be as a whole",
      invariant: "mcp-large-replies-are-the-same-message",
    },
    "keep-alives-between-messages": {
      title:
        "while a large reply is written in pieces, keep-alives fall due after every piece and none lands inside a message",
      invariant: "mcp-large-replies-keep-alives-apart",
    },
    "never-in-memory-twice": {
      title:
        "while a reply of 58 MB is sent its session holds the result once, whatever its shape, and nothing of it once the client has it",
      invariant: "mcp-large-replies-are-held-once",
    },
    "let-go-when-nobody-reads": {
      title:
        "a large reply is let go when its client leaves in the middle, and when it stops reading for long, which then ends with an error",
      invariant: "mcp-large-replies-are-let-go",
    },
  },
} as const satisfies TestFile;

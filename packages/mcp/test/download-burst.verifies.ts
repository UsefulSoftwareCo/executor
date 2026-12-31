import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-download-burst",
  kind: "invariant",
  tests: {
    "fits-the-session": {
      title:
        "15 copies of one 5.6 MB file fetched at once, then 600 clients reconnecting, stay well inside a session's memory and all are answered",
      invariant: "mcp-download-burst-fits-the-session",
    },
    "different-files-fit-too": {
      title:
        "30 different files of 2.9 MB, fetched at once with a tool the session has not used before, stay well inside its memory and all arrive",
      invariant: "mcp-new-tool-downloads-fit-the-session",
    },
  },
} as const satisfies TestFile;

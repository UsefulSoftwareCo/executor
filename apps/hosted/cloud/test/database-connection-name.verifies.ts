import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-database-connection-name",
  kind: "invariant",
  tests: {
    "sessions-and-events-match": {
      title: "MCP session objects and Worker events connect to the database under one name",
      invariant: "sessions-and-events-connect-under-one-name",
    },
  },
} as const satisfies TestFile;

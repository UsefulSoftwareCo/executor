import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-agent-name",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "only-the-owner": {
      title:
        "only the grant owner's browser in its organization can set or clear its name, and a new sign-in starts with the program name",
      verifies: [
        "http cloud PUT /api/organizations/:organization/mcp-agents/:agent/name",
        "http self-host PUT /api/organizations/:organization/mcp-agents/:agent/name",
      ],
    },
  },
} as const satisfies TestFile;

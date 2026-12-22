import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-mcp-browser-visit",
  kind: "surface",
  surfaces: ["cloud-api"],
  tests: {
    "browser-visit-links-to-dashboard": {
      title:
        "opening the MCP address in a browser says what it is for and links to the dashboard, and an assistant's unauthenticated request is answered as before",
      verifies: ["http cloud * /mcp"],
    },
  },
} as const satisfies TestFile;

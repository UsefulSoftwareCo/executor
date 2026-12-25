import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-session-location",
  kind: "invariant",
  tests: {
    "callers-run-beside-the-database": {
      title:
        "Every production Worker that opens another Worker's MCP session objects is placed in the database's region",
      invariant: "cloud-session-callers-run-beside-the-database",
    },
    "no-location-hint": {
      title: "The MCP gateway asks for session objects without a location hint",
      invariant: "cloud-session-objects-take-no-location-hint",
    },
  },
} as const satisfies TestFile;

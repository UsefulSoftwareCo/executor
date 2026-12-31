import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-old-flags",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "each-flag-accepted": {
      title:
        "executor mcp accepts every flag of Executor 1's executor mcp, alone and together, as --flag value and --flag=value, and names those without effect on standard error only",
      verifies: ["connections.stdio/executor-1-flags", "cli executor mcp"],
    },
    "loose-host-refused": {
      title:
        "with a sign-in looser than Executor 1 was, every flag of its executor mcp, alone or together, stops the command before any MCP request, with the reason on standard error only",
      verifies: ["connections.stdio/too-loose-stops", "cli executor mcp"],
    },
    "loosened-while-running": {
      title:
        "a sign-in that starts to accept approvals itself while executor mcp runs with a flag of Executor 1 gets no further request through",
      verifies: ["connections.stdio/too-loose-stops", "cli executor mcp"],
    },
    "leaves-quietly": {
      title:
        "executor mcp ends without an error when its client leaves while the host holds a request open",
      verifies: ["connections.stdio/output-is-mcp-only", "cli executor mcp"],
    },
    "output-is-mcp-only": {
      title:
        "executor mcp prints nothing on standard output for its help, an unknown flag, a wrong value or a host that does not answer",
      verifies: ["connections.stdio/output-is-mcp-only", "cli executor mcp"],
    },
    "executor-1-commands-named": {
      title:
        "a command only Executor 1 has fails with that fact and the command that runs it in Executor 1, and any other unknown command keeps the usual error",
      verifies: ["install.upgrade/executor-1-command"],
    },
  },
} as const satisfies TestFile;

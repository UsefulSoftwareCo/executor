import type { Feature } from "../../contracts/feature.ts";
import { cli, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "connections.stdio",
  title: "Executor over stdio",
  summary:
    "Serve Executor's MCP endpoint over standard input and output, with the CLI's sign-in, for clients that start a command.",
  reaches: [
    reach(
      "cli",
      [
        "Add executor mcp as the command of an MCP client, such as claude mcp add executor -- executor mcp",
      ],
      [cli("executor mcp")],
    ),
  ],
  behaviors: [
    {
      id: "serve-host",
      outcome: "works",
      observed: "executor mcp serves the MCP tools of the host the CLI uses, signed in as the CLI.",
      proof: "The client lists skills, search, describe, call, execute and resume.",
    },
    {
      id: "local-by-default",
      outcome: "works",
      observed:
        "Without a hosted sign-in, executor mcp serves the local Executor, starting it if needed.",
      proof: "The client finds the local apps' tools.",
    },
    {
      id: "other-version",
      outcome: "works",
      observed:
        "When the npm launcher starts a stable Executor 2 on a computer that also has an Executor 1 setup and nobody has chosen between them, executor mcp begins the server's instructions with that fact, that the Executor 1 data is unchanged, and the commands that choose either version. After a choice the instructions no longer say so.",
      proof:
        "An MCP client reads the launcher's notice first in the server's instructions, and without a notice the usual instructions alone.",
    },
    {
      id: "asks-as-flagged",
      outcome: "works",
      observed:
        "An entry with any flag of Executor 1's executor mcp asks for approvals at least as strictly as Executor 1 did: in the browser with --elicitation-mode browser, otherwise through the agent. When the sign-in is looser and its host lets one connection be stricter, the connection is; the flags never loosen a sign-in. The instructions then leave out the shell commands, which use a sign-in of their own.",
      proof:
        "A tool that asks for approval waits for the answer, though the same sign-in without the flag runs it at once.",
    },
    {
      id: "too-loose-stops",
      outcome: "fails",
      observed:
        "When the sign-in is looser than that and the connection cannot be stricter, executor mcp stops before it serves any tool. When a sign-in is loosened on its host later, the running command refuses every further request.",
      proof:
        "The error on standard error names the flags, the sign-in's setting and how to change it.",
    },
    {
      id: "executor-1-flags",
      outcome: "works",
      observed:
        "--scope, --no-artifacts and --search-tools of Executor 1's executor mcp are accepted and have no effect of their own.",
      proof:
        "One line on standard error names them as having no effect; for --scope it also says that the folder's Executor 1 setup is not used.",
    },
    {
      id: "output-is-mcp-only",
      outcome: "works",
      observed:
        "executor mcp keeps standard output for MCP messages: its help and its errors go to standard error.",
      proof: "Standard output stays empty when the command refuses a flag or cannot start.",
    },
    {
      id: "host-unreachable",
      outcome: "fails",
      observed:
        "When the host cannot be reached, the command fails with a message instead of serving no tools.",
      proof: "The client reports the server failed to start.",
    },
  ],
};

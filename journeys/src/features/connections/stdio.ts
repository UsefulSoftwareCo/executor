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
      id: "host-unreachable",
      outcome: "fails",
      observed:
        "When the host cannot be reached, the command fails with a message instead of serving no tools.",
      proof: "The client reports the server failed to start.",
    },
  ],
};

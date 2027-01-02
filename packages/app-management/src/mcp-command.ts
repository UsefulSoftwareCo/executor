import { Effect } from "effect";
import { Command } from "effect/cli";
import { headerEnvSetting } from "./contracts/header-env.ts";
import { targetFlags, toolsTarget, type LocalServer } from "./implementation/hosts.ts";
import { loadModule, relayModule } from "./load-module.ts";

const relayClient = loadModule(relayModule, () => import("./implementation/relay.ts"));

export const mcpCommand = <E, R>(localServer?: Effect.Effect<LocalServer, E, R>) =>
  Command.make("mcp", { host: targetFlags }).pipe(
    Command.withGlobalFlags([headerEnvSetting]),
    Command.withDescription(
      "Serve the resolved host's MCP endpoint over stdio, with this CLI's sign-in, for MCP clients such as `claude mcp add executor -- executor mcp`",
    ),
    Command.withHandler(({ host }) =>
      toolsTarget(host, localServer, { fresh: true }).pipe(
        Effect.flatMap((target) => Effect.flatMap(relayClient, ({ relay }) => relay(target))),
      ),
    ),
  );

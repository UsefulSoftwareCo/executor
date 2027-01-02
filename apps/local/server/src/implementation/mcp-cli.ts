import { mcpCommand } from "@executor-js/app-management/mcp-command";
import { Command } from "effect/cli";
import { executorCommand } from "../contracts/startup.ts";
import { localServer } from "./local-server.ts";

export const cli = executorCommand.pipe(Command.withSubcommands([mcpCommand(localServer)]));

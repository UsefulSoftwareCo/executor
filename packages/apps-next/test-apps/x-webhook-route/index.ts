import { Layer } from "effect";
import { Mcp } from "./mcp.ts";
import { messages } from "./webhooks.ts";

export const app = Layer.mergeAll(Mcp, messages);

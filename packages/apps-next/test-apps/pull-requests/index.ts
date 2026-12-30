import { Layer } from "effect";
import { Mcp } from "./mcp.ts";
import { SeenLive } from "./seen.ts";
import { pulls } from "./webhooks.ts";

export const app = Layer.mergeAll(Mcp, pulls, SeenLive);

import { Layer } from "effect";
import { DigestLive } from "./digest.ts";
import { FridayDigest } from "./job.ts";
import { Mcp } from "./tools.ts";

export { accounts, settings } from "./config.ts";

export const app = Layer.mergeAll(Mcp, DigestLive, FridayDigest);

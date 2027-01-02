import * as Cloudflare from "alchemy/Cloudflare";
import { Config, Effect, Schema } from "effect";
import { QuietStreamShares, quietStreamsSetting } from "../contracts/quiet-streams.ts";
import { quietStreamsFor } from "../implementation/mcp-quiet-stream.ts";

export const quietStreamsBinding = Config.String(quietStreamsSetting).pipe(
  Config.withDefault(""),
  Effect.flatMap(Schema.decodeUnknownEffect(QuietStreamShares)),
  Effect.map((shares) => ({ [quietStreamsSetting]: shares })),
  Effect.orDie,
);

export const cloudQuietStreams = Effect.map(Cloudflare.WorkerEnvironment, (environment) => {
  const shares = (environment as Record<string, unknown>)[quietStreamsSetting];
  return quietStreamsFor(typeof shares === "string" ? shares : "");
});

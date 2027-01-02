import { Config, Effect, Schema } from "effect";

const setting = "EXECUTOR_MCP_REPLIES_IN_PIECES_FROM";
const standard = "20000000";

// external: a number of characters, or "off".
const Limit = Schema.String.check(Schema.isPattern(/^(?:off|[1-9]\d{0,8})$/u));

export const largeRepliesBinding = Config.String(setting).pipe(
  Config.withDefault(standard),
  Effect.flatMap(Schema.decodeUnknownEffect(Limit)),
  Effect.map((limit) => ({ [setting]: limit })),
  Effect.orDie,
);

export const repliesInPieces = (environment: object) => {
  const limit = (environment as Record<string, unknown>)[setting] ?? standard;
  return limit === "off" ? {} : { inPiecesFrom: Number(limit) };
};

import { Effect, Schema } from "effect";
import { rawStream } from "./raw-stream.ts";

export interface HoldRequest {
  readonly messages: number;
  readonly everyMs: number;
  readonly idleAt?: number;
  readonly idleMs?: number;
}

const Echo = Schema.Struct({
  index: Schema.Number,
  replies: Schema.Array(Schema.String),
  heldMs: Schema.Number,
});
const Failed = Schema.Struct({ error: Schema.Unknown });

export const realtimeEndpoint = (openaiBase: string) => {
  const url = new URL(`${openaiBase.replace(/\/$/u, "")}/_emulate/openai/websocket`);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.href;
};

export const holdThrough = (
  url: string,
  key: string,
  hold: HoldRequest,
  headers: Record<string, string> = {},
) =>
  Effect.map(
    rawStream(url, JSON.stringify(hold), {
      authorization: `Bearer ${key}`,
      accept: "application/x-ndjson",
      ...headers,
    }),
    (raw) => {
      const parsed = raw.lines.map((line) => {
        const value = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(line.text);
        return { at: line.at, value: value._tag === "Some" ? value.value : line.text };
      });
      const echoes = parsed.flatMap((line) =>
        Schema.is(Echo)(line.value) ? [{ at: line.at, ...line.value }] : [],
      );
      const errors = parsed.flatMap((line) =>
        Schema.is(Failed)(line.value) ? [line.value.error] : [],
      );
      const answered = echoes.filter((echo) => echo.replies.includes(`ping ${echo.index}`));
      const gaps = echoes.slice(1).map((echo, index) => ({
        index: echo.index,
        ms: echo.at - echoes[index]!.at,
      }));
      const worst = gaps.reduce<{ index: number; ms: number } | null>(
        (most, gap) => (most === null || gap.ms > most.ms ? gap : most),
        null,
      );
      return {
        request: hold,
        status: raw.status,
        how: raw.how,
        complete: raw.complete,
        error: raw.error,
        lines: raw.lines.length,
        echoes: echoes.length,
        answered: answered.length,
        errors: errors.slice(0, 3),
        firstLine: raw.lines[0]?.text.slice(0, 500) ?? null,
        worstGap: worst,
        idleGapMs:
          hold.idleAt === undefined
            ? null
            : (gaps.find((gap) => gap.index === hold.idleAt)?.ms ?? null),
        heldMs: echoes.at(-1)?.heldMs ?? null,
        spanMs: raw.endedAt - raw.startedAt,
      };
    },
  );

export const fiveMinutes: HoldRequest = {
  messages: 300,
  everyMs: 1_000,
  idleAt: 150,
  idleMs: 60_000,
};
export const manyMessages: HoldRequest = { messages: 1_200, everyMs: 20 };

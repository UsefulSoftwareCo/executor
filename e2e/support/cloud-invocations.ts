import { Effect, Schedule, Schema } from "effect";
import type { Telemetry } from "./evidence.ts";

class NotDelivered extends Schema.TaggedError<NotDelivered>()("NotDelivered", {}) {}

const number = (value: string | undefined) => {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const percentile = (values: ReadonlyArray<number>, p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0
    ? null
    : sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
};

export interface Invocation {
  readonly at: number;
  readonly traceId: string;
  readonly script: string;
  readonly entrypoint: string | null;
  readonly kind: string;
  readonly outcome: string | null;
  readonly cpuMs: number | null;
  readonly wallMs: number | null;
  readonly tags: Readonly<Record<string, string>>;
}

export const brief = (row: Invocation, since: number) => ({
  afterMs: row.at - since,
  script: row.script,
  entrypoint: row.entrypoint,
  kind: row.kind,
  outcome: row.outcome,
  cpuMs: row.cpuMs,
  wallMs: row.wallMs,
});

export const summarize = (rows: ReadonlyArray<Invocation>) => {
  const groups = new Map<string, Array<Invocation>>();
  for (const row of rows) {
    const key = `${row.script} | ${row.entrypoint ?? "-"} | ${row.kind}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([key, list]) => {
    const cpu = list.flatMap((row) => (row.cpuMs === null ? [] : [row.cpuMs]));
    const wall = list.flatMap((row) => (row.wallMs === null ? [] : [row.wallMs]));
    return {
      key,
      count: list.length,
      cpuMs: { p50: percentile(cpu, 50), p90: percentile(cpu, 90), max: percentile(cpu, 100) },
      wallMs: { p50: percentile(wall, 50), p90: percentile(wall, 90), max: percentile(wall, 100) },
    };
  });
};

export const stageInvocations = (telemetry: typeof Telemetry.Service, from: number, to: number) =>
  Effect.gen(function* () {
    const minutes = Math.ceil((Date.now() - from) / 60_000) + 2;
    const found = yield* telemetry.searchRecent("cloudflare.invocation", {}, minutes).pipe(
      Effect.flatMap((found) =>
        found.data.some(({ span }) => Date.parse(span.startTime) >= to)
          ? Effect.succeed(found)
          : Effect.fail(new NotDelivered()),
      ),
      Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 12 }),
    );
    return found.data
      .map(({ traceId, span }): Invocation => {
        const tags = span.tags;
        return {
          at: number(tags["cloudflare.event.timestamp_ms"]) ?? Date.parse(span.startTime),
          traceId,
          script: tags["cloudflare.script_name"] ?? "unknown",
          entrypoint: tags["cloudflare.entrypoint"] ?? null,
          kind:
            tags["cloudflare.rpc.method"] !== undefined
              ? `rpc ${tags["cloudflare.rpc.method"]}`
              : tags["http.request.method"] !== undefined
                ? `http ${tags["http.request.method"]}`
                : "other (alarm)",
          outcome: tags["cloudflare.outcome"] ?? null,
          cpuMs: number(tags["cloudflare.cpu_time_ms"]),
          wallMs: number(tags["cloudflare.wall_time_ms"]),
          tags,
        };
      })
      .filter((row) => row.at >= from - 5_000)
      .sort((a, b) => a.at - b.at);
  });

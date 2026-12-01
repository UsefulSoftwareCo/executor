import { Effect, Schema } from "effect";

const Answer = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Unknown)),
});

const questions = {
  calls:
    "SELECT kind, count(*) AS n, sum(coalesce(length(id),0) + coalesce(length(name),0) + coalesce(length(via),0) + coalesce(length(caller_user),0) + coalesce(length(caller_org),0) + coalesce(length(reference),0) + coalesce(length(trace_id),0) + coalesce(length(version),0) + coalesce(length(outcome),0) + coalesce(length(error_tag),0) + coalesce(length(error_message),0) + coalesce(length(approval),0) + coalesce(length(start),0) + 8 * 6) AS bytes FROM records_invocations GROUP BY kind ORDER BY bytes DESC",
  traces:
    "SELECT count(DISTINCT trace_id) AS traces, count(*) AS parts, sum(length(spans)) AS span_bytes, sum(length(logs)) AS log_bytes, sum(span_count) AS spans, sum(log_count) AS logs FROM records_traces",
  spanParts:
    "SELECT count(*) AS spans, sum(length(json_extract(s.value, '$.attributes'))) AS attributes, sum(length(json_extract(s.value, '$.events'))) AS events, sum(length(json_extract(s.value, '$.name'))) AS names, sum(length(s.value)) AS total FROM records_traces t, json_each(t.spans) s",
  logParts:
    "SELECT count(*) AS logs, sum(length(json_extract(l.value, '$.message'))) AS message, sum(length(json_extract(l.value, '$.annotations'))) AS annotations, sum(length(l.value)) AS total FROM records_traces t, json_each(t.logs) l",
  attributeKeys:
    "SELECT a.key AS key, count(*) AS n, sum(length(a.key) + length(a.value)) AS bytes FROM records_traces t, json_each(t.spans) s, json_each(json_extract(s.value, '$.attributes')) a GROUP BY a.key ORDER BY bytes DESC LIMIT 20",
  spanNames:
    "SELECT json_extract(s.value, '$.name') AS name, count(*) AS n, sum(length(s.value)) AS bytes FROM records_traces t, json_each(t.spans) s GROUP BY name ORDER BY bytes DESC LIMIT 20",
  runs: "SELECT kind, count(*) AS n, sum(coalesce(length(run),0) + coalesce(length(name),0) + coalesce(length(execution_id),0) + coalesce(length(slot),0) + coalesce(length(status),0) + coalesce(length(payload),0) + coalesce(length(caller_user),0) + coalesce(length(version_started),0) + coalesce(length(version_last),0) + coalesce(length(error),0) + coalesce(length(trace_id),0) + 8 * 8) AS bytes, sum(coalesce(length(payload),0)) AS payload, sum(coalesce(length(error),0)) AS error FROM records_runs GROUP BY kind",
  steps:
    "SELECT count(*) AS n, sum(coalesce(length(run),0) + coalesce(length(step),0) + coalesce(length(status),0) + coalesce(length(error),0) + coalesce(length(version),0) + coalesce(length(trace_id),0) + 8 * 6) AS bytes, sum(coalesce(length(error),0)) AS error FROM records_steps",
} as const;

export const recordsBreakdown = <E, R>(ask: (sql: string) => Effect.Effect<unknown, E, R>) =>
  Effect.gen(function* () {
    const answers: Record<string, unknown> = {};
    for (const [name, sql] of Object.entries(questions)) {
      const answer = yield* ask(sql);
      const decoded = Schema.decodeUnknownOption(Answer)(answer);
      answers[name] =
        decoded._tag === "Some"
          ? decoded.value.rows.map((row) =>
              Object.fromEntries(
                decoded.value.columns.map((column, index) => [column, row[index]]),
              ),
            )
          : answer;
    }
    return answers;
  });

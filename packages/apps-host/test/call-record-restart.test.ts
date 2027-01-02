import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { type RecordsWorkerd, startRecords } from "../testing/prepare-records.ts";
import type { Invocation } from "../testing/stateless-host.ts";
import declarations from "./call-record-restart.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const workerdOnce = Effect.acquireRelease(
  promise(() => startRecords()),
  (started) => promise(() => started.stop()),
);

const workerdForHistories = Effect.map(workerdOnce, (workerd) => ({ workerd, histories: 0 }));

const start = 1_700_000_000_000;
const unansweredMs = 660_000;
const expiredMs = 960_000;
const approvalExpired =
  "Nobody answered this approval before it expired, so the call did not go on.";
const outcomeUnknown =
  "The app host that ran this call was replaced before it recorded how the call ended, so whether it finished is not known. The caller's own answer says what it got.";
const restarted = { tag: "Restarted", message: "The app host was restarted." };

const call = (
  id: string,
  outcome: Invocation["outcome"],
  startedAt: number,
  extra: Partial<Invocation> = {},
): Invocation => ({
  id,
  kind: "tool",
  name: "search",
  via: "mcp",
  callerUser: "user",
  callerOrg: "organization",
  reference: null,
  traceId: `trace-${id}`,
  version: "build",
  startedAt,
  durationMs: 0,
  outcome,
  statusCode: null,
  errorTag: null,
  errorMessage: null,
  bytesOut: null,
  ...extra,
});

const running = (id: string, startedAt: number) => call(id, "running", startedAt);
const deploying = (id: string, startedAt: number) =>
  call(id, "running", startedAt, {
    kind: "internal",
    name: "deploy steps",
    via: "deploy",
    callerUser: null,
    callerOrg: null,
    traceId: null,
    errorMessage: "load 5 ms",
  });
const waiting = (id: string, startedAt: number) =>
  call(id, "awaiting_approval", startedAt, { traceId: null, approval: `approval-${id}` });

const recordsOf = (workerd: RecordsWorkerd, object: string) => {
  const run = <A>(method: string, ...args: ReadonlyArray<unknown>) =>
    workerd.post<{ readonly value: A; readonly rowsRead: number }>(
      "/records",
      { method, args },
      object,
    );
  const sql = (...setup: ReadonlyArray<string>) =>
    workerd.post(
      "/host-sql",
      { setup, query: { sql: "SELECT 1", maxRows: 1, maxBytes: 100, maxCellChars: 100 } },
      object,
    );
  return {
    run,
    sql,
    closeOrphans: (now: number) =>
      run("closeRunning", restarted.tag, restarted.message, now, now).then((it) => it.rowsRead),
    sweep: async (now: number) => {
      const unanswered = await run("closeUnanswered", now, unansweredMs);
      const expired = await run("closeExpiredApprovals", now, expiredMs);
      return unanswered.rowsRead + expired.rowsRead;
    },
    fresh: () =>
      workerd.post("/records", { method: "usageToday", args: [], measuresUsage: false }, object),
    rows: async (columns = "*") => {
      const { value } = await run<{
        readonly value: {
          readonly columns: ReadonlyArray<string>;
          readonly rows: ReadonlyArray<ReadonlyArray<unknown>>;
        };
      }>("query", `SELECT ${columns} FROM records_invocations ORDER BY id`);
      return value.value.rows.map((row) =>
        Object.fromEntries(value.value.columns.map((column, at) => [column, row[at]])),
      );
    },
  };
};

const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

const readingEveryCall = {
  closeOrphans: (now: number) =>
    `UPDATE records_invocations SET outcome = 'cut_off', error_tag = ${quoted(restarted.tag)},
       error_message = ${quoted(restarted.message)}, duration_ms = MAX(0, ${now} - started_at)
     WHERE outcome = 'running' AND started_at < ${now}`,
  sweep: (now: number) => [
    `UPDATE records_invocations SET outcome = 'unknown', error_tag = 'OutcomeUnknown',
       error_message = ${quoted(outcomeUnknown)}, duration_ms = MAX(0, ${now} - started_at)
     WHERE outcome = 'running' AND status_code IS NULL AND started_at < ${now - unansweredMs}`,
    `UPDATE records_invocations SET outcome = 'denied', error_tag = 'ApprovalExpired',
       error_message = ${quoted(approvalExpired)}, duration_ms = MAX(0, ${now} - started_at)
     WHERE outcome = 'awaiting_approval' AND started_at < ${now - expiredMs}`,
  ],
};

const Slot = Schema.Literals([0, 1, 2]);
const Step = Schema.Union([
  Schema.Struct({ does: Schema.Literals(["begin", "deploy", "ask", "ask late"]), slot: Slot }),
  Schema.Struct({
    does: Schema.Literal("finish"),
    slot: Slot,
    start: Schema.NullOr(Schema.Literals(["warm", "cold"])),
  }),
  Schema.Struct({
    does: Schema.Literals(["deploy step", "answer", "approve", "deny"]),
    slot: Slot,
  }),
  Schema.Struct({ does: Schema.Literal("wait"), ms: Schema.Literals([400_000, 700_000]) }),
  Schema.Struct({ does: Schema.Literal("sweep"), whole: Schema.Boolean }),
  Schema.Struct({
    does: Schema.Literal("restart"),
    called: Schema.Boolean,
    whole: Schema.Boolean,
  }),
]);

tests(declarations, {
  "restart-reads-only-open-calls": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const records = recordsOf(workerd, "records");
        const kept = 10_000;
        yield* promise(() => records.run("invocation", call("first", "ok", start)));
        yield* promise(() =>
          records.sql(
            `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${kept - 1})
             INSERT INTO records_invocations (id, kind, name, started_at, duration_ms, outcome, status_code, start)
             SELECT 'kept' || i, 'tool', 'kept', ${start} + i, 5, 'ok', 200, 'warm' FROM n`,
          ),
        );
        for (const row of [running("call", start), deploying("deploy", start)])
          yield* promise(() => records.run("invocation", row));
        yield* promise(() => records.run("invocation", waiting("approval", start)));
        yield* promise(() => workerd.restart());
        const now = start + kept + expiredMs;
        const rowsRead = yield* promise(
          async () => (await records.closeOrphans(now)) + (await records.sweep(now)),
        );
        expect(rowsRead).toBeGreaterThan(0);
        expect(rowsRead).toBeLessThan(50);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "restart-closes-each-kind-of-open-call": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const called = recordsOf(workerd, "called");
        const idle = recordsOf(workerd, "idle");
        const finished = call("finished", "ok", start, { statusCode: 200, start: "warm" });
        for (const records of [called, idle])
          for (const row of [
            finished,
            running("call", start),
            deploying("deploy", start + 1),
            waiting("approval", start + 2),
          ])
            yield* promise(() => records.run("invocation", row));
        yield* promise(() => workerd.restart());
        const closed = (records: typeof called) =>
          promise(() =>
            records.rows("id, outcome, error_tag, error_message, started_at, duration_ms"),
          );
        const row = (
          id: string,
          startedAt: number,
          outcome: Invocation["outcome"],
          durationMs: number,
          tag: string | null,
          message: string | null,
        ) => ({
          id,
          outcome,
          error_tag: tag,
          error_message: message,
          started_at: startedAt,
          duration_ms: durationMs,
        });
        const kept = row("finished", start, "ok", 0, null, null);
        const { tag, message } = restarted;
        yield* promise(() => called.closeOrphans(start + 100));
        expect(yield* closed(called)).toEqual([
          row("approval", start + 2, "awaiting_approval", 0, null, null),
          row("call", start, "cut_off", 100, tag, message),
          row("deploy", start + 1, "cut_off", 99, tag, message),
          kept,
        ]);
        const now = start + expiredMs + 10;
        yield* promise(() => idle.sweep(now));
        expect(yield* closed(idle)).toEqual([
          row("approval", start + 2, "denied", expiredMs + 8, "ApprovalExpired", approvalExpired),
          row("call", start, "unknown", expiredMs + 10, "OutcomeUnknown", outcomeUnknown),
          row("deploy", start + 1, "unknown", expiredMs + 9, "OutcomeUnknown", outcomeUnknown),
          kept,
        ]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "open-calls-store-no-start": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce, "records");
        const started = { start: "cold", startMs: 12 } as const;
        for (const [method, row] of [
          ["begin", running("begun", start)],
          ["invocation", deploying("deploy", start)],
          ["invocation", waiting("approval", start)],
          ["finish", running("finished as running", start)],
          ["finish", call("finished", "ok", start, { statusCode: 200 })],
        ] as const)
          yield* promise(() => records.run(method, { ...row, ...started }));
        const stored = () => promise(() => records.rows("id, outcome, start, start_ms"));
        const open = { start: null, start_ms: null };
        const finished = { id: "finished", outcome: "ok", start: "cold", start_ms: 12 };
        expect(yield* stored()).toEqual([
          { id: "approval", outcome: "awaiting_approval", ...open },
          { id: "begun", outcome: "running", ...open },
          { id: "deploy", outcome: "running", ...open },
          finished,
          { id: "finished as running", outcome: "running", ...open },
        ]);
        yield* promise(() => records.sweep(start + expiredMs + 1));
        expect(yield* stored()).toEqual([
          { id: "approval", outcome: "denied", ...open },
          { id: "begun", outcome: "unknown", ...open },
          { id: "deploy", outcome: "unknown", ...open },
          finished,
          { id: "finished as running", outcome: "unknown", ...open },
        ]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "sweeps-match-a-full-read": property(
    { steps: Schema.Array(Step).check(Schema.isMinLength(8), Schema.isMaxLength(30)) },
    ({ steps }, { reached, setup, trace }) =>
      promise(async () => {
        const history = setup.histories++;
        const [swept, whole, both] = [
          recordsOf(setup.workerd, `swept-${history}`),
          recordsOf(setup.workerd, `whole-${history}`),
          recordsOf(setup.workerd, `both-${history}`),
        ];
        const all = [swept, whole, both];
        const write = (method: string, ...args: ReadonlyArray<unknown>) =>
          Promise.all(all.map((records) => records.run(method, ...args)));
        await write("usageToday");
        const latest = new Map<string, Invocation>();
        let now = start;
        let ids = 0;
        for (const step of steps) {
          trace(step);
          now += 1_000;
          const open = (key: string, row: Invocation) => {
            latest.set(key, row);
            return write("invocation", row);
          };
          const known = (key: string) =>
            "slot" in step ? latest.get(`${key} ${step.slot}`) : undefined;
          switch (step.does) {
            case "begin":
              await open(`call ${step.slot}`, running(`call-${ids++}`, now));
              break;
            case "deploy":
              await open(`deploy ${step.slot}`, deploying(`deploy-${ids++}`, now));
              break;
            case "ask":
              await open(`approval ${step.slot}`, waiting(`approval-${ids++}`, now));
              break;
            case "ask late":
              await open(
                `approval ${step.slot}`,
                waiting(`approval-${ids++}`, now - 2 * expiredMs),
              );
              break;
            case "finish": {
              const row = known("call");
              if (row === undefined) break;
              await write("finish", {
                ...row,
                outcome: "ok",
                statusCode: 200,
                durationMs: now - row.startedAt,
                start: step.start,
                startMs: step.start === "cold" ? 7 : null,
              });
              break;
            }
            case "deploy step": {
              const row = known("deploy");
              if (row !== undefined)
                await write("invocation", { ...row, durationMs: now - row.startedAt });
              break;
            }
            case "answer": {
              const row = known("call");
              if (row !== undefined)
                await write("answered", row.id, "ok", 200, now - row.startedAt);
              break;
            }
            case "approve":
            case "deny": {
              const { approval } = known("approval") ?? {};
              if (approval !== undefined)
                await write(
                  "invocation",
                  call(`decision-${ids++}`, step.does === "deny" ? "denied" : "ok", now, {
                    approval,
                    start: step.does === "deny" ? null : "warm",
                  }),
                );
              break;
            }
            case "wait":
              now += step.ms;
              break;
            case "restart":
              await Promise.all(all.map((records) => records.fresh()));
              if (!step.called) break;
              await swept.closeOrphans(now);
              await whole.sql(readingEveryCall.closeOrphans(now));
              if (step.whole) await both.sql(readingEveryCall.closeOrphans(now));
              else await both.closeOrphans(now);
              break;
            case "sweep":
              await swept.sweep(now);
              await whole.sql(...readingEveryCall.sweep(now));
              await both.fresh();
              if (step.whole) await both.sql(...readingEveryCall.sweep(now));
              else await both.sweep(now);
          }
          if (step.does !== "sweep" && step.does !== "restart") continue;
          const [bySweeps, byWhole, byBoth] = await Promise.all([
            swept.rows(),
            whole.rows(),
            both.rows(),
          ]);
          expect(bySweeps).toEqual(byWhole);
          expect(byBoth).toEqual(byWhole);
          for (const row of byWhole) {
            if (row.start !== null) reached("a call with a start");
            if (row.error_tag !== null) reached(`${row.kind} closed as ${row.outcome}`);
          }
        }
      }),
    {
      runs: 60,
      setup: workerdForHistories,
      mustReach: [
        "a call with a start",
        "tool closed as cut_off",
        "tool closed as unknown",
        "tool closed as denied",
        "internal closed as cut_off",
        "internal closed as unknown",
      ],
    },
  ),
});

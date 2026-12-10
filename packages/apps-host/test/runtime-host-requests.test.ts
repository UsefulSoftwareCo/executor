import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { makeHostWake, type WakeSend } from "../../apps-next/src/internal/host-wake.ts";
import { sqlWrite, type SqlWrite } from "../../apps-next/src/internal/sql-writes.ts";
import { makeTelemetry } from "../../apps-next/src/internal/telemetry.ts";
import declarations from "./runtime-host-requests.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const tables: ReadonlyArray<{ readonly name: string; readonly counts: SqlWrite }> = [
  { name: "cluster_messages", counts: "work" },
  { name: "cluster_replies", counts: "work" },
  { name: "cluster_runners", counts: "none" },
  { name: "cluster_locks", counts: "none" },
  { name: "cluster_migrations", counts: "none" },
  { name: "cluster_runner_migrations", counts: "none" },
  { name: "effect_sql_migrations", counts: "none" },
  { name: "apps_runs", counts: "none" },
  { name: "notes", counts: "data" },
  { name: "messages", counts: "data" },
  { name: "cluster_notes", counts: "data" },
  { name: "app_cluster_messages", counts: "data" },
  { name: "cluster_messages_archive", counts: "data" },
  { name: "apps_runs_archive", counts: "data" },
];

const shapes: ReadonlyArray<{ readonly sql: (table: string) => string; readonly writes: boolean }> =
  [
    { sql: (t) => `INSERT INTO ${t} (id, at) VALUES (?, ?)`, writes: true },
    { sql: (t) => `INSERT OR REPLACE INTO ${t} (id) VALUES (?)`, writes: true },
    { sql: (t) => `UPDATE ${t} SET last_read = ? WHERE id IN (1, 2)`, writes: true },
    { sql: (t) => `DELETE FROM ${t} WHERE id = ?`, writes: true },
    { sql: (t) => `REPLACE INTO ${t} VALUES (?)`, writes: true },
    {
      sql: (t) => `WITH ids AS (SELECT 1 AS id) UPDATE ${t} SET a = 1 WHERE id IN ids`,
      writes: true,
    },
    { sql: (t) => `SELECT * FROM ${t} WHERE processed = 0`, writes: false },
    { sql: (t) => `CREATE TABLE IF NOT EXISTS ${t} (id INTEGER)`, writes: false },
  ];

const quotes: ReadonlyArray<(table: string) => string> = [
  (t) => t,
  (t) => `"${t}"`,
  (t) => `\`${t}\``,
  (t) => `[${t}]`,
];

const statement = Arbitrary.all({
  table: choose(tables),
  shape: choose(shapes),
  quote: choose(quotes),
  upper: choose([false, true]),
  leading: choose(["", "  ", "\n        "]),
});

type Step = { readonly kind: number; readonly value: number; readonly flag: number };

const step = Arbitrary.all({ kind: between(0, 5), value: between(-5, 60), flag: between(0, 1) });

type TelemetryBatch = NonNullable<ReturnType<ReturnType<typeof makeTelemetry>["take"]>>;

const sooner = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);

interface InFlight {
  readonly at: number;
  readonly send: WakeSend;
  landed: boolean;
  failed: boolean;
  untouchedWhileInFlight: boolean;
}

const runWakes = (
  steps: ReadonlyArray<Step>,
  context: { trace: (step: unknown) => void; reached: (label: string) => void },
) =>
  Effect.gen(function* () {
    const wake = makeHostWake();
    let now = 1_000;
    let appNext: number | null = null;
    let hostWake: number | null = null;
    let recheck: number | null = null;
    let exact: number | null = null;
    const inFlight: Array<InFlight> = [];

    const report = (settled: boolean) =>
      Effect.gen(function* () {
        const at = settled ? now : appNext;
        if (at === null) return;
        const sends = settled || wake.needs(at);
        if (!settled && exact !== null && at >= exact) {
          if (sends)
            return yield* new Violation({
              message: `the app sent setWake(${at}) though it last told the host ${exact} alone and nothing has happened since`,
            });
          context.reached("skipped a wake at or after the one the host has");
        }
        if (!sends) return;
        if (!settled && exact !== null && at < exact) context.reached("sent an earlier wake");
        if (inFlight.length > 0) context.reached("overlapping sends");
        for (const other of inFlight) other.untouchedWhileInFlight = false;
        exact = null;
        inFlight.push({
          at,
          send: wake.telling(),
          landed: false,
          failed: false,
          untouchedWhileInFlight: inFlight.length === 0,
        });
        context.trace({ send: at, settled, now });
      });

    const land = (entry: InFlight, fails: boolean) => {
      entry.landed = true;
      entry.failed = fails;
      if (fails) return;
      if (entry.at > now) hostWake = entry.at;
      else {
        recheck = now;
        context.reached("a send landed after the host's clock passed it");
      }
    };

    const reply = (entry: InFlight) => {
      inFlight.splice(inFlight.indexOf(entry), 1);
      if (entry.failed) {
        wake.untold(entry.send);
        return;
      }
      wake.told(entry.send, entry.at, now);
      if (entry.untouchedWhileInFlight && entry.at > now) exact = entry.at;
    };

    for (const { kind, value, flag } of steps) {
      context.trace({ kind, value, flag, now, appNext, hostWake, recheck });
      if (kind === 0) appNext = value === -5 ? null : now + value;
      else if (kind === 1) yield* report(flag === 1);
      else if (kind === 2) {
        const waiting = inFlight.filter((entry) => !entry.landed);
        const entry = waiting[Math.abs(value) % Math.max(1, waiting.length)];
        if (entry !== undefined) land(entry, flag === 1);
      } else if (kind === 3) {
        const landed = inFlight.filter((entry) => entry.landed);
        const entry = landed[Math.abs(value) % Math.max(1, landed.length)];
        if (entry !== undefined) reply(entry);
      } else if (kind === 4) {
        wake.answered(appNext);
        for (const entry of inFlight) entry.untouchedWhileInFlight = false;
        exact = null;
        if (flag === 1) {
          hostWake = appNext;
          recheck = null;
          context.reached("the host kept an answer's next wake");
        } else context.reached("the host read an answer and kept its own wake");
      } else now += Math.max(0, value);
    }

    const drain = () => {
      for (const entry of inFlight.filter((entry) => !entry.landed)) land(entry, false);
      while (inFlight[0] !== undefined) reply(inFlight[0]);
    };
    drain();
    yield* report(false);
    drain();

    if (appNext === null) return;
    const callsBy = sooner(hostWake, recheck);
    if (callsBy === null || callsBy > Math.max(appNext, now))
      return yield* new Violation({
        message: `the app's next wake is ${appNext} (now ${now}), but the host will call it ${callsBy === null ? "never" : `at ${callsBy}`}`,
      });
  });

const notes = Arbitrary.all({ max: between(2, 40), count: between(0, 45) });

tests(declarations, {
  "only-work-writes-report": property(
    { statement },
    ({ statement: s }) =>
      Effect.gen(function* () {
        const text = s.shape.sql(s.quote(s.table.name));
        const query = s.leading + (s.upper ? text : text.toLowerCase());
        const expected = s.shape.writes ? s.table.counts : "none";
        const counted = sqlWrite(query);
        if (counted !== expected)
          return yield* new Violation({
            message: `${JSON.stringify(query)} counts as ${counted}, not ${expected}`,
          });
      }),
    { runs: 1000 },
  ),
  "host-wakes-by-next-work": property(
    { steps: Arbitrary.array(step, { maxLength: 40 }) },
    ({ steps }, context) => runWakes(steps, context),
    {
      runs: 3000,
      mustReach: [
        "skipped a wake at or after the one the host has",
        "sent an earlier wake",
        "overlapping sends",
        "a send landed after the host's clock passed it",
        "the host kept an answer's next wake",
        "the host read an answer and kept its own wake",
      ],
      regressions: {
        "a read's answer is not a wake the host keeps": {
          steps: [
            { kind: 0, value: 30, flag: 0 },
            { kind: 1, value: 0, flag: 0 },
            { kind: 2, value: 0, flag: 0 },
            { kind: 3, value: 0, flag: 0 },
            { kind: 0, value: 10, flag: 0 },
            { kind: 4, value: 0, flag: 0 },
          ],
        },
      },
    },
  ),
  "telemetry-waits-for-answers": property(
    { notes },
    ({ notes: { max, count } }) =>
      Effect.gen(function* () {
        const telemetry = makeTelemetry({ maxBuffered: max });
        const written = Array.from({ length: count }, (_, index) => `line ${index}`);
        for (const line of written) telemetry.note(line);
        const exported: Array<TelemetryBatch> = [];
        yield* Effect.promise(() =>
          telemetry.relieve({
            export: async (batch) => {
              exported.push(batch);
            },
          }),
        );
        const kept = written.slice(Math.max(0, count - max));
        const dropped = count - kept.length;
        const pressing = kept.length >= max / 2 || dropped > 0;
        const lines = (batch: TelemetryBatch | undefined) =>
          batch?.logs.map((log) => log.message.join(" ")) ?? [];
        const left = telemetry.take();
        const [sent, ...more] = exported;
        if (pressing) {
          if (sent === undefined || more.length > 0 || left !== undefined)
            return yield* new Violation({
              message: `${kept.length} of ${max} lines with ${dropped} dropped made ${exported.length} exports and left ${lines(left).length} lines`,
            });
          if (JSON.stringify(lines(sent)) !== JSON.stringify(kept) || sent.dropped !== dropped)
            return yield* new Violation({
              message: `the export carried ${JSON.stringify(lines(sent))} with ${sent.dropped} dropped, not ${JSON.stringify(kept)} with ${dropped}`,
            });
          return;
        }
        if (exported.length > 0)
          return yield* new Violation({
            message: `${kept.length} of ${max} lines went to the host in ${exported.length} exports of the app's own`,
          });
        if (JSON.stringify(lines(left)) !== JSON.stringify(kept) || (left?.dropped ?? 0) !== 0)
          return yield* new Violation({
            message: `the answer would carry ${JSON.stringify(lines(left))}, not ${JSON.stringify(kept)}`,
          });
      }),
    { runs: 500 },
  ),
});

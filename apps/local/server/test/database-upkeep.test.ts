import { cpSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import {
  Clock,
  ConfigProvider,
  Effect,
  FileSystem,
  Logger,
  References,
  Schema,
  Tracer,
  type Duration,
} from "effect";
import { openStorage } from "../src/implementation/storage.ts";
import declarations from "./database-upkeep.verifies.ts";

const newDirectory = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.makeTempDirectoryScoped());

const opened = (directory: string, version = "2.0.0-beta.1") =>
  Effect.gen(function* () {
    const clock = yield* makeControlledClock(0);
    const { sql } = yield* openStorage(directory).pipe(
      Effect.provideService(Clock.Clock, clock.clock),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ EXECUTOR_BUILD_VERSION: version }),
      ),
    );
    yield* Effect.yieldNow;
    const vacuumed = sql<{ readonly name: string }>`select relname as name
      from pg_stat_user_tables where last_vacuum is not null`.pipe(
      Effect.map((tables) => tables.map(({ name }) => name)),
    );
    return { clock, sql, vacuumed };
  });

const tables = ["First", "Second", "Third"];
const Rows = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 300 }));

const preparedWith = (rows: number) =>
  Effect.gen(function* () {
    const directory = yield* newDirectory;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { sql } = yield* opened(directory);
        for (const table of tables)
          yield* sql`create table ${sql(table)} as
            select i as id from generate_series(1, ${rows}::int) i`;
      }),
    );
    return directory;
  });

const startedWith = (rows: number) => Effect.flatMap(preparedWith(rows), (path) => opened(path));

const killedDuring = (directory: string, statement: string, within: Duration.Input) =>
  Effect.gen(function* () {
    const killed = yield* newDirectory;
    let copied = false;
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const attribute = span.attribute.bind(span);
        span.attribute = (key, value) => {
          attribute(key, value);
          if (copied || value !== statement) return;
          cpSync(directory, killed, { recursive: true });
          copied = true;
        };
        return span;
      },
    });
    const { clock } = yield* opened(directory).pipe(Effect.provideService(Tracer.Tracer, tracer));
    yield* clock.advance(within);
    expect(copied, `${statement} started`).toBe(true);
    return killed;
  });

const inStorage = <A, E>(
  test: Effect.Effect<A, E, Effect.Services<typeof newDirectory> | NodeServices.NodeServices>,
) => test.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

tests(declarations, {
  "deleted-space-is-reused": property(
    { rows: Schema.Int.check(Schema.isBetween({ minimum: 300, maximum: 700 })) },
    ({ rows }) =>
      Effect.gen(function* () {
        const { clock, sql } = yield* opened(yield* newDirectory);
        yield* sql`create table "Replaced daily" (id integer primary key, body text not null)`;
        const replaceRows = Effect.gen(function* () {
          yield* sql`delete from "Replaced daily"`;
          yield* sql`insert into "Replaced daily"
            select i, repeat('x', 1000) from generate_series(1, ${rows}::int) i`;
          yield* clock.advance("25 hours");
          const [table] = yield* sql<{ readonly bytes: number }>`
            select pg_total_relation_size('"Replaced daily"')::int as bytes`;
          return table?.bytes ?? 0;
        });
        const [first = 0, ...later] = yield* Effect.replicateEffect(replaceRows, 6);
        expect(later.at(-1), `sizes by day: ${[first, ...later].join(", ")}`).toBeLessThan(
          3 * first,
        );
        expect(yield* sql`select id from "Replaced daily"`).toHaveLength(rows);
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "tables-are-not-rewritten": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const { clock, sql, vacuumed } = yield* startedWith(rows);
        const files = sql`select relname, pg_relation_filenode(oid) as file from pg_class
          where relkind in ('r', 'i') and relnamespace = 'public'::regnamespace order by relname`;
        const before = yield* files;
        yield* clock.advance("6 minutes");
        expect(yield* files).toEqual(before);
        expect(yield* vacuumed).toEqual(expect.arrayContaining(tables));
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "a-start-comes-first": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const { clock, vacuumed } = yield* startedWith(rows);
        expect((yield* clock.pending).map(({ millis }) => millis)).toEqual([300_000, 300_000]);
        yield* clock.advance("299 seconds");
        expect(yield* vacuumed).toEqual([]);
        yield* clock.advance("1 minute");
        expect(yield* vacuumed).toEqual(expect.arrayContaining(tables));
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "requests-run-between-tables": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const { clock, vacuumed } = yield* startedWith(rows);
        yield* clock.advance("5 minutes");
        for (const done of [1, 2, 3]) {
          expect(yield* vacuumed).toHaveLength(done);
          yield* clock.advance("49 millis");
          expect(yield* vacuumed).toHaveLength(done);
          yield* clock.advance("1 millis");
        }
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "a-damaged-table-stops-no-other": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const warnings: Array<{ readonly table: unknown; readonly text: string }> = [];
        const logger = Logger.make((entry) => {
          warnings.push({
            table: entry.fiber.getRef(References.CurrentLogAnnotations).table,
            text: Logger.formatJson.log(entry),
          });
        });
        const [damaged = "", ...others] = tables;
        const { clock, sql, vacuumed } = yield* startedWith(rows).pipe(
          Effect.provide(Logger.layer([logger])),
        );
        yield* sql`update pg_class set relfilenode = 4000000000 where relname = ${damaged}`;
        for (const table of others) yield* sql`alter table ${sql(table)} set (fillfactor = 90)`;
        yield* clock.advance("6 minutes");
        expect(yield* vacuumed).toEqual(expect.arrayContaining(others));
        expect(warnings).toEqual([
          { table: damaged, text: expect.stringMatching(/could not open file .*4000000000/u) },
        ]);
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "a-backlog-is-cleared-in-steps": property(
    { kept: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 2_000 })) },
    ({ kept }) =>
      Effect.gen(function* () {
        const statements: Array<string> = [];
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            const attribute = span.attribute.bind(span);
            span.attribute = (key, value) => {
              attribute(key, value);
              if (key === "db.query.text" && typeof value === "string") statements.push(value);
            };
            return span;
          },
        });
        const { clock, sql } = yield* opened(yield* newDirectory).pipe(
          Effect.provideService(Tracer.Tracer, tracer),
        );
        yield* sql`create table "Backlog" (id integer primary key, body text not null)
          with (fillfactor = 20)`;
        yield* sql`insert into "Backlog"
          select i, repeat('x', 800) from generate_series(1, 6000) i`;
        yield* sql`delete from "Backlog" where id > ${kept}::int`;
        const sizes = sql<{ readonly file: number; readonly index: number }>`select
          pg_relation_filenode('"Backlog"')::int as file,
          pg_relation_size('"Backlog_pkey"')::int as index`;
        const [before] = yield* sizes;
        statements.length = 0;
        yield* clock.advance("10 minutes");
        const [after] = yield* sizes;
        const work = statements.filter(
          (text) => /"Backlog/u.test(text) && !text.startsWith("comment"),
        );
        const reads = work.filter((text) => text.includes("ctid"));
        expect(reads.length, "reads of a few megabytes each").toBeGreaterThan(5);
        expect(work.slice(reads.length)).toEqual([
          'reindex index "Backlog_pkey"',
          'vacuum "Backlog"',
        ]);
        expect(after?.file, "the table is never rewritten").toBe(before?.file);
        expect(after?.index).toBeLessThan(before?.index ?? 0);
        yield* sql`insert into "Backlog"
          select i, repeat('x', 800) from generate_series(10001, 13000) i`;
        const [reused] = yield* sql`select
          pg_relation_size('"Backlog"') <= 6000 * 8192 as "reused"`;
        expect(reused).toEqual({ reused: true });
        expect(yield* sql`select id from "Backlog"`).toHaveLength(kept + 3000);
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "the-log-is-bounded": property(
    { rounds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 8 })) },
    ({ rounds }) =>
      Effect.gen(function* () {
        const { clock, sql } = yield* opened(yield* newDirectory);
        yield* sql`create table "Written" (body text not null)`;
        const log = sql<{
          readonly bytes: number;
        }>`select sum(size)::int as bytes from pg_ls_waldir()`;
        const round = Effect.gen(function* () {
          yield* sql`insert into "Written"
            select repeat('x', 800) from generate_series(1, 45000) i`;
          yield* sql`truncate "Written"`;
          yield* clock.advance("1 hour");
          return (yield* log)[0]?.bytes ?? 0;
        });
        const largest = Math.max(...(yield* Effect.replicateEffect(round, rounds)));
        expect(largest).toBeLessThan(130 * 1024 * 1024);
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "a-cut-off-table-waits-a-day": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const [cutOff = "", ...others] = tables;
        const directory = yield* preparedWith(rows);
        const killed = yield* killedDuring(directory, `vacuum "${cutOff}"`, "6 minutes");
        const next = yield* opened(killed);
        yield* next.clock.advance("23 hours");
        const done = yield* next.vacuumed;
        expect(done).toEqual(expect.arrayContaining(others));
        expect(done).not.toContain(cutOff);
        yield* next.clock.advance("2 hours");
        expect(yield* next.vacuumed).toContain(cutOff);
      }).pipe(inStorage),
    { runs: 1 },
  ),
  "a-table-cut-off-twice-is-left": property(
    { rows: Rows },
    ({ rows }) =>
      Effect.gen(function* () {
        const [cutOff = "", ...others] = tables;
        const statement = `vacuum "${cutOff}"`;
        const directory = yield* preparedWith(rows);
        const once = yield* killedDuring(directory, statement, "6 minutes");
        const twice = yield* killedDuring(once, statement, "25 hours");
        const warnings: Array<unknown> = [];
        const logger = Logger.make((entry) => {
          warnings.push([
            entry.fiber.getRef(References.CurrentLogAnnotations).table,
            Logger.formatJson.log(entry),
          ]);
        });
        const third = yield* opened(twice).pipe(Effect.provide(Logger.layer([logger])));
        yield* third.clock.advance("50 hours");
        const done = yield* third.vacuumed;
        expect(done).toEqual(expect.arrayContaining(others));
        expect(done).not.toContain(cutOff);
        expect(warnings).toEqual([
          [cutOff, expect.stringMatching(/stopped twice .* until the next version.* two minutes/u)],
        ]);
        const upgraded = yield* opened(twice, "2.0.0-beta.2");
        yield* upgraded.clock.advance("6 minutes");
        expect(yield* upgraded.vacuumed).toContain(cutOff);
      }).pipe(inStorage),
    { runs: 1 },
  ),
});

import { PgliteClient } from "@effect/sql-pglite";
import { makeControlledClock } from "@executor-js/lab";
import { Cause, Clock, ConfigProvider, Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { DatabaseStored } from "@executor-js/sdk/pglite-upkeep";
import { selfHostDatabaseSchema } from "../src/implementation/database-schema.ts";
import { productStorage } from "./product-storage.ts";

const settings = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      BETTER_AUTH_URL: "http://localhost:4400",
      BETTER_AUTH_SECRET: "a-secret-only-this-test-uses-0123456789",
    },
  }),
);

export const backlogged = (rows: number) =>
  Effect.gen(function* () {
    const storage = yield* productStorage;
    const clock = yield* makeControlledClock(0);
    const confirmed: Array<{ readonly copy: string; readonly vacuums: number }> = [];
    const services = yield* Layer.build(
      selfHostDatabaseSchema.pipe(
        Layer.provide(
          Layer.succeed(
            DatabaseStored,
            Effect.promise(async () => {
              if (confirmed.length > 0) return;
              const { rows: done } = await storage.live.query(
                "select 1 from pg_stat_user_tables where last_vacuum is not null",
              );
              confirmed.push({ copy: storage.copy(), vacuums: done.length });
            }),
          ),
        ),
        Layer.provideMerge(PgliteClient.layer({ liveClient: storage.live })),
        Layer.provide(settings),
      ),
    ).pipe(Effect.provideService(Clock.Clock, clock.clock));
    const sql = Context.get(services, SqlClient.SqlClient);
    yield* sql`create table backlog (id integer primary key, body text not null)`;
    yield* sql`create index backlog_body on backlog (left(body, 40))`;
    yield* sql`insert into backlog
      select i, repeat(md5(i::text), 25) from generate_series(1, ${rows}::int) i`;
    yield* sql`delete from backlog where id % 5 > 0`;
    const contentsOf = (copy: string) =>
      Effect.gen(function* () {
        const pg = yield* storage.recovered(copy);
        return yield* Effect.promise(async () => {
          await pg.exec("create extension if not exists amcheck");
          await pg.query(`select bt_index_check(c.oid, true) from pg_index i
            join pg_class c on c.oid = i.indexrelid where i.indrelid = 'backlog'::regclass`);
          const [found] = (
            await pg.query<{ readonly rows: number; readonly sound: boolean }>(`select
              count(*)::int as rows, bool_and(body = repeat(md5(id::text), 25)) as sound
              from backlog`)
          ).rows;
          return found;
        });
      }).pipe(
        Effect.scoped,
        Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
      );
    const markedIn = (copy: string) =>
      Effect.gen(function* () {
        const pg = yield* storage.recovered(copy);
        const { rows } = yield* Effect.promise(() =>
          pg.query<{ readonly name: string }>(
            "select relname as name from pg_class where obj_description(oid, 'pg_class') like 'Executor upkeep%'",
          ),
        );
        return rows;
      }).pipe(Effect.scoped);
    return { storage, clock, sql, contentsOf, confirmed, markedIn };
  });

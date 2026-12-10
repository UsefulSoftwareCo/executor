import { Effect } from "effect";
import { SqlClient } from "effect/sql";

const schemaStep = "better-auth-schema:";

const localSteps = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists executor_local_steps (
      name text primary key,
      created_at timestamp with time zone not null default now()
    )`;
  return sql;
});

export const authSchemaRecorded = (fingerprint: string) =>
  Effect.gen(function* () {
    const sql = yield* localSteps;
    const found =
      yield* sql`select 1 from executor_local_steps where name = ${schemaStep + fingerprint}`;
    return found.length > 0;
  });

export const recordAuthSchema = (fingerprint: string) =>
  Effect.gen(function* () {
    const sql = yield* localSteps;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`delete from executor_local_steps where starts_with(name, ${schemaStep})`;
        yield* sql`insert into executor_local_steps (name) values (${schemaStep + fingerprint})`;
      }),
    );
  });

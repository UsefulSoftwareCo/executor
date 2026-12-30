import { makeExecutorStorage } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { SqlClient, type Statement } from "effect/sql";
import type { DataStepJournal } from "../contracts/data-steps.ts";
import { EarlierReleaseUnknown } from "../contracts/earlier-release.ts";

const lastConversion = "10_profile_app_copies";
const buildConversion = "3_build_framework_once";
const passesBeforeGivingUp = 3;

const Found = Schema.Array(Schema.Struct({ found: Schema.Boolean }));
const Steps = Schema.Array(
  Schema.Struct({ name: Schema.String, completed: Schema.Boolean, pass: Schema.Int }),
);

export const earlierReleaseConverts = (journal: DataStepJournal) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    if (!(yield* storage.openedByEarlierRelease)) return false;
    const found = (statement: Statement.Statement<unknown>) =>
      statement.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Found)),
        Effect.map((rows) => rows[0]?.found === true),
      );
    const exists = (table: string) => found(sql`select to_regclass(${table}) is not null as found`);
    const holds = (table: string, rows: Statement.Fragment = sql.literal("true")) =>
      Effect.flatMap(exists(table), (present) =>
        present
          ? found(sql`select exists (select 1 from ${sql(table)} where ${rows}) as found`)
          : Effect.succeed(false),
      );
    const recorded = `${journal}_data_steps`;
    const steps = (yield* exists(recorded))
      ? yield* sql`select name, completed_at is not null as completed, pass
          from ${sql(recorded)} where mode = 'apply'`.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Steps)),
        )
      : [];
    const completed = (name: string) => steps.some((step) => step.name === name && step.completed);
    if (completed(lastConversion)) return false;
    if (steps.some((step) => !step.completed && step.pass > passesBeforeGivingUp)) return false;
    return (
      (yield* holds(
        "executor_installations",
        sql`enabled and accounts::jsonb not in ('{}'::jsonb, 'null'::jsonb)`,
      )) ||
      (yield* holds("executor_oauth_clients")) ||
      (yield* holds("executor_profile_app_copies")) ||
      (!completed(buildConversion) && (yield* holds("executor_deployments")))
    );
  }).pipe(Effect.mapError((cause) => new EarlierReleaseUnknown({ cause })));

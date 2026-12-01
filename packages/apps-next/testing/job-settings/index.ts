/**
 * A fixture: a scheduled job, and an activity of a workflow the job starts, each read a setting.
 * Both must see the value a person set, not the declared default.
 */
import { Accounts, Provider, Settings } from "apps";
import { Config, Cron, DateTime, Effect, Layer, Schema } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { Activity, Workflow } from "effect/workflow";

const Service = Provider.apiKey({ name: "Service", label: "API key", hosts: ["service.example"] });
export const accounts = Accounts.declare({ user: { service: Service }, app: {} });
export const hooks = Accounts.hooks(accounts, { onLink: () => Effect.log("linked") });

export const settings = Settings.declare({
  MODE: Settings.text("Mode", { default: "a" }),
  TOPIC: Settings.text("Topic"),
});

const record = (place: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const mode = `${yield* settings.MODE}/${yield* Config.String("TOPIC").pipe(Config.withDefault("none"))}`;
    yield* sql`INSERT INTO seen (place, mode, at) VALUES (${place}, ${mode}, ${Date.now()})`;
  }).pipe(Effect.orDie);

const Read = Workflow.make("Read", {
  payload: { slot: Schema.String },
  idempotencyKey: ({ slot }) => slot,
});

const ReadLive = Read.toLayer(({ slot }) =>
  Activity.make({ name: `read-${slot}`, execute: record("activity") }),
);

const Job = ClusterCron.make({
  name: "read-setting",
  cron: Cron.parseUnsafe("* * * * * *", "UTC"),
  calculateNextRunFromPrevious: true,
  execute: Effect.gen(function* () {
    yield* record("job");
    const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
    yield* Read.execute({ slot }, { discard: true });
  }).pipe(Effect.orDie),
});

export const app = Layer.mergeAll(
  ReadLive,
  Job,
  HttpRouter.add(
    "GET",
    "/seen",
    Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
      Effect.map(sql`SELECT place, mode, at FROM seen ORDER BY id`, (rows) =>
        HttpServerResponse.jsonUnsafe(rows),
      ),
    ).pipe(Effect.orDie),
  ),
);

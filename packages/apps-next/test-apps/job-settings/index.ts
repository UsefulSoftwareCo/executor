/**
 * Not one of the example apps: the platform's own check that a scheduled job reads the app's
 * settings as they are now. The job records the MODE it read, its slot (a run started by hand
 * has a slot off the schedule), and the id of the copy of the app that ran it, made once when
 * that copy started.
 */
import { Settings } from "apps";
import { Cron, DateTime, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { ClusterCron } from "effect/cluster";
import { SqlClient } from "effect/sql";
import { every } from "./schedule.ts";

export const settings = Settings.declare({ MODE: Settings.text("Mode", { default: "a" }) });

const Seen = Tool.make("seen", {
  description: "What each run of the job read",
  success: Schema.Array(
    Schema.Struct({
      mode: Schema.String,
      slot: Schema.String,
      copy: Schema.String,
      at: Schema.Finite,
    }),
  ),
  dependencies: [SqlClient.SqlClient],
}).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Seen);

const appFor = (copy: string) =>
  Layer.mergeAll(
    ClusterCron.make({
      name: "read-mode",
      cron: Cron.parseUnsafe(every, "UTC"),
      calculateNextRunFromPrevious: true,
      execute: Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const mode = yield* settings.MODE;
        const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime);
        yield* sql`INSERT INTO seen (mode, slot, copy, at) VALUES (${mode}, ${slot}, ${copy}, ${Date.now()})`;
      }).pipe(Effect.orDie),
    }),
    McpServer.toolkit(Tools).pipe(
      Layer.provide(
        Tools.toLayer({
          seen: () =>
            Effect.flatMap(
              Effect.service(SqlClient.SqlClient),
              (sql) =>
                sql<{
                  mode: string;
                  slot: string;
                  copy: string;
                  at: number;
                }>`SELECT mode, slot, copy, at FROM seen ORDER BY id`,
            ).pipe(Effect.orDie),
        }),
      ),
      Layer.provide(
        McpServer.layerHttpRequestScoped({
          name: "job-settings",
          version: "1.0.0",
          path: "/mcp",
          protocols: [McpProtocol.v2026_07_28],
        }),
      ),
    ),
  );

export const app = Layer.unwrap(
  Effect.map(
    Effect.sync(() => crypto.randomUUID()),
    appFor,
  ),
);

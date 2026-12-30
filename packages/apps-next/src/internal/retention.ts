/**
 * Retention of ended runs in the app's own database, through Effect's own
 * `MessageStorage`. Without it every scheduled run and every workflow
 * execution stays in `cluster_messages` and `cluster_replies` for good.
 *
 * - A scheduled run (`ClusterCron`) completed longer ago than
 *   {@link SCHEDULED_RUN_RETENTION}: `MessageStorage.deleteProcessed`.
 * - A workflow run that ended longer ago than {@link WORKFLOW_RUN_RETENTION}:
 *   `MessageStorage.clearAddress` for the workflow and its clock. A run that
 *   is asleep, waiting or retrying has not ended and is never touched.
 *
 * When a workflow run ended is the `ended_at` of its row in `apps_runs`, which
 * the records recorder keeps with the run's payload. Once Effect's rows for a
 * run are cleared its `apps_runs` row goes too, so "run again" is offered for
 * exactly as long as it can work. Pruning is a bounded step inside `wake()`,
 * never a timer.
 */
import { Clock, Duration, Effect } from "effect";
import { EntityAddress, EntityId, EntityType, MessageStorage, ShardId } from "effect/cluster";
import { SqlClient } from "effect/sql";
import { RUNS_TABLE } from "./records.ts";

/** How long a completed scheduled run is kept. */
export const SCHEDULED_RUN_RETENTION = Duration.days(1);
/** How long a workflow run is kept after it ended. */
export const WORKFLOW_RUN_RETENTION = Duration.days(30);
/** At most this many of each kind are pruned per wake. */
export const PRUNE_LIMIT = 100;

const CLOCK_ENTITY = "Workflow/-/DurableClock";

export interface Periods {
  readonly scheduledMs: number;
  readonly workflowMs: number;
}

export const defaultPeriods: Periods = {
  scheduledMs: Duration.toMillis(SCHEDULED_RUN_RETENTION),
  workflowMs: Duration.toMillis(WORKFLOW_RUN_RETENTION),
};

/** One bounded pruning step. Returns how many runs of each kind it removed, and which workflow runs. */
export const prune = (periods: Periods = defaultPeriods) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* MessageStorage.MessageStorage;
    const now = yield* Clock.currentTimeMillis;
    let scheduled = 0;
    const jobs = yield* sql<{ entity_type: string }>`
      SELECT DISTINCT entity_type FROM cluster_messages WHERE entity_type LIKE 'ClusterCron/%'`;
    for (const { entity_type } of jobs) {
      scheduled += yield* storage.deleteProcessed({
        entityType: entity_type,
        completedBefore: now - periods.scheduledMs,
        limit: PRUNE_LIMIT,
      });
    }
    const tables = yield* sql<{ n: number }>`
      SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ${RUNS_TABLE}`;
    const ended =
      tables[0]!.n === 0
        ? []
        : yield* sql<{ workflow: string; execution_id: string }>`
      SELECT workflow, execution_id FROM ${sql(RUNS_TABLE)}
      WHERE ended_at IS NOT NULL AND ended_at < ${now - periods.workflowMs} LIMIT ${PRUNE_LIMIT}`;
    for (const { workflow, execution_id } of ended) {
      const entityId = EntityId.make(execution_id);
      for (const type of [`Workflow/${workflow}`, CLOCK_ENTITY]) {
        const shards = yield* sql<{ shard_id: string }>`
          SELECT DISTINCT shard_id FROM cluster_messages WHERE entity_type = ${type} AND entity_id = ${execution_id}`;
        for (const { shard_id } of shards)
          yield* storage.clearAddress(
            EntityAddress.make({
              entityType: EntityType.make(type),
              entityId,
              shardId: ShardId.fromString(shard_id),
            }),
          );
      }
      yield* sql`DELETE FROM ${sql(RUNS_TABLE)} WHERE workflow = ${workflow} AND execution_id = ${execution_id}`;
    }
    return {
      scheduled,
      workflows: ended.length,
      removed: ended.map(({ workflow, execution_id }) => ({ workflow, executionId: execution_id })),
    };
  });

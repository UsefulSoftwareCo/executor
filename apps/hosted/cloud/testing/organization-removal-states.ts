import {
  makeOrganizationRemovals,
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
  OrganizationId,
} from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { Effect, Exit } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { migrateOrganizationRemovalStarts } from "../src/implementation/migrations.ts";
import {
  dispatchOrganizationRemovals,
  OrganizationRemovalStart,
} from "../src/infrastructure/organization-removal-workflow.ts";

export type RemovalState = "held" | "erasing" | "running" | "done";

export const removalStates = (states: ReadonlyArray<RemovalState>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const organization = (index: number) => OrganizationId.make(`org_${index}`);
    const save = (index: number, status: RemovalState) =>
      sql`insert into hosted_organization_removal (organization_id, instance_id, status, finished_at)
        values (${organization(index)}, ${`run_${index}`}, ${status}, ${status === "done" ? new Date(0) : null})`;
    const records = sql`select organization_id, instance_id, status
      from hosted_organization_removal order by organization_id`;
    yield* migrateOrganizationRemovals;
    yield* migrateOrganizationRemovalStarts;
    for (const [index, status] of states.entries())
      if (status === "running" || status === "done") yield* save(index, status);
    const earlier = yield* records;
    yield* migrateOrganizationRemovalStates;
    const migrated = yield* records;
    for (const [index, status] of states.entries())
      if (status === "erasing") yield* save(index, status);
      else if (status === "held")
        yield* sql`insert into hosted_organization_removal
          (organization_id, instance_id, status, erase_at)
          values (${organization(index)}, ${`run_${index}`}, 'held', now() - interval '1 day')`;
    const { tombstones, removals } = makeOrganizationRemovals(Effect.succeed(sql));
    const saved = yield* records;
    const started: Array<string> = [];
    yield* dispatchOrganizationRemovals.pipe(
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.provideService(OrganizationRemovalStart, (removed) =>
        Effect.sync(() => void started.push(removed)),
      ),
    );
    const outcomes = yield* Effect.forEach(states, (_, index) =>
      Effect.gen(function* () {
        return {
          removed: yield* tombstones(organization(index)),
          started: started.includes(organization(index)),
          beganAgain: Exit.isSuccess(
            yield* Effect.exit(removals.begin(organization(index), "another")),
          ),
        };
      }),
    );
    return { outcomes, earlier, migrated, saved, after: yield* records };
  }).pipe(Effect.provide(pgliteLayer()));

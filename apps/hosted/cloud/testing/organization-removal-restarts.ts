import {
  makeOrganizationRemovals,
  migrateOrganizationRemovals,
  OrganizationId,
  restartableRemoval,
} from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { restartFailedOrganizationRemovals } from "../src/infrastructure/organization-removal-workflow.ts";

export interface SavedRemoval {
  readonly instance: "restartable" | "earlier";
  readonly run: "errored" | "running" | "terminated" | "complete" | "missing";
  readonly status: "running" | "done";
  readonly minutesAgo: number;
}

export const removalRestarts = (saved: ReadonlyArray<SavedRemoval>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    const { removals } = makeOrganizationRemovals(Effect.succeed(sql));
    const runs = new Map<string, { readonly index: number; status: string }>();
    for (const [index, removal] of saved.entries()) {
      const organization = OrganizationId.make(`org_${index}`);
      if (removal.instance === "earlier")
        yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
          values (${organization}, ${organization})`;
      // external: beginning again keeps the instance the removal already has.
      const { instance } = yield* removals.begin(organization, restartableRemoval(organization));
      yield* sql`update hosted_organization_removal set status = ${removal.status},
        started_at = now() - ${removal.minutesAgo}::int * interval '1 minute',
        finished_at = ${removal.status === "done" ? new Date(0) : null}
        where organization_id = ${organization}`;
      if (removal.run !== "missing") runs.set(instance, { index, status: removal.run });
    }
    const restarted: Array<number> = [];
    const workflow = {
      get: (id: string) =>
        Effect.suspend(() => {
          const run = runs.get(id);
          return run === undefined
            ? Effect.die(new Error("instance.not_found"))
            : Effect.succeed({
                status: () => Effect.sync(() => ({ status: run.status })),
                restart: () =>
                  Effect.sync(() => {
                    restarted.push(run.index);
                    run.status = "running";
                  }),
              });
        }),
    } as unknown as Parameters<typeof restartFailedOrganizationRemovals>[0];
    const job = restartFailedOrganizationRemovals(workflow).pipe(
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
    );
    yield* job;
    yield* job;
    return restarted.toSorted((a, b) => a - b);
  }).pipe(Effect.provide(pgliteLayer()));

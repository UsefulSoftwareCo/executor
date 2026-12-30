import { migrateOrganizationRemovals, OrganizationId } from "@executor-js/hosted-server";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { seatReconcileCandidates, syncSeats } from "../src/implementation/billing-seats.ts";
import { migrateBillingSeats } from "../src/implementation/migrations.ts";

const live = OrganizationId.make("org_live");
const removed = OrganizationId.make("org_removed");
const leaving = OrganizationId.make("org_leaving");

export const seatsSent = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table organization (id text primary key)`;
  yield* sql`create table member (id text primary key, "organizationId" text not null)`;
  yield* migrateOrganizationRemovals;
  yield* migrateBillingSeats;
  const remove = (organization: OrganizationId) =>
    sql`insert into hosted_organization_removal (organization_id, instance_id)
      values (${organization}, ${organization})`;
  for (const organization of [live, removed, leaving]) {
    yield* sql`insert into organization values (${organization})`;
    yield* sql`insert into member values (${`${organization}_1`}, ${organization}),
      (${`${organization}_2`}, ${organization})`;
  }
  yield* remove(removed);
  const candidates = (yield* seatReconcileCandidates)
    .map(({ organization }) => organization)
    .toSorted();
  const sent: Array<readonly [OrganizationId, number]> = [];
  const read: Array<OrganizationId> = [];
  yield* Effect.forEach([live, removed, leaving], (organization) =>
    syncSeats(organization, "verify", {
      read: Effect.gen(function* () {
        read.push(organization);
        if (organization === leaving) yield* remove(leaving);
        return { usage: 1, seatPlan: true };
      }),
      update: (count) => Effect.sync(() => void sent.push([organization, count])),
      noPlan: Effect.die("Every organization here has a plan"),
      failed: Effect.die("The seats did not settle"),
      database: (work) => Effect.orDie(Effect.provideService(work, SqlClient.SqlClient, sql)),
    }),
  );
  const recorded = yield* sql`select organization_id as organization, synced_count as count
    from cloud_billing_seats order by organization_id`;
  return { candidates, read, sent, recorded };
}).pipe(Effect.provide(pgliteLayer()));

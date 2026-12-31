import { migrateOrganizationRemovals, OrganizationId } from "@executor-js/hosted-server";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { BillingUnavailable } from "../src/contracts/billing.ts";
import {
  reconcileSeats,
  recordNoPlan,
  seatReconcileCandidates,
  syncSeats,
  type SeatBalance,
} from "../src/implementation/billing-seats.ts";
import { migrateBillingSeats } from "../src/implementation/migrations.ts";

export type Billed = SeatBalance | "unavailable";

export const checkSeats = (
  organizations: Readonly<Record<string, Billed>>,
  days: ReadonlyArray<Readonly<Record<string, Billed>>>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const database = <A, E>(work: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      Effect.orDie(Effect.provideService(work, SqlClient.SqlClient, sql));
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table member (id text primary key, "organizationId" text not null)`;
    yield* migrateOrganizationRemovals;
    yield* migrateBillingSeats;
    for (const organization of Object.keys(organizations)) {
      yield* sql`insert into organization values (${organization})`;
      yield* sql`insert into member values (${`${organization}_1`}, ${organization}),
        (${`${organization}_2`}, ${organization})`;
    }
    const billed = new Map(Object.entries(organizations));
    const reports = [];
    for (const day of [{}, ...days]) {
      for (const [organization, value] of Object.entries(day)) billed.set(organization, value);
      const sent: Array<string> = [];
      const ended: Array<string> = [];
      const unchecked: Array<string> = [];
      const candidates = (yield* database(seatReconcileCandidates)).map(
        ({ organization }) => organization,
      );
      const outcome = yield* reconcileSeats(
        candidates,
        (organization) =>
          syncSeats(organization, "verify", {
            read: Effect.suspend(() => {
              const value = billed.get(organization) ?? "unavailable";
              return value === "unavailable"
                ? Effect.fail(new BillingUnavailable())
                : Effect.succeed(value);
            }),
            update: (count) =>
              Effect.sync(() => {
                const value = billed.get(organization);
                if (typeof value === "object") billed.set(organization, { ...value, usage: count });
                sent.push(organization);
              }),
            noPlan: Effect.map(database(recordNoPlan(OrganizationId.make(organization))), (was) => {
              if (was) ended.push(organization);
            }),
            failed: Effect.fail(new BillingUnavailable()),
            database,
          }),
        (organizations) => Effect.sync(() => void unchecked.push(...organizations)),
      );
      reports.push({ outcome, sent: sent.toSorted(), ended, unchecked: unchecked.toSorted() });
    }
    return reports;
  }).pipe(Effect.provide(pgliteLayer()));

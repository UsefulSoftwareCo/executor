import { OrganizationId, organizationPresent } from "@executor-js/hosted-server";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { jobUnits, type JobError } from "../contracts/job-outcome.ts";

const Seats = Schema.Array(
  Schema.Struct({
    count: Schema.NumberFromString,
    synced: Schema.NullOr(Schema.Number),
    present: Schema.Boolean,
  }),
);
const Live = Schema.Array(Schema.Struct({ count: Schema.NumberFromString }));

export const seatCounts = (organization: OrganizationId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql`select (select count(*) from member m where m."organizationId" = o.id)::text as count,
          s.synced_count as synced, ${organizationPresent(sql, organization)} as present
        from organization o left join cloud_billing_seats s on s.organization_id = o.id
        where o.id = ${organization}`;
    return (yield* Schema.decodeUnknownEffect(Seats)(rows))[0];
  });

export const recordSeats = (organization: OrganizationId, count: number, seatPlan: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql`insert into cloud_billing_seats (organization_id, synced_count, seat_plan, checked_at)
        select id, ${count}, ${seatPlan}, now() from organization where id = ${organization}
          and ${organizationPresent(sql, organization)}
      on conflict (organization_id) do update set synced_count = excluded.synced_count,
        seat_plan = excluded.seat_plan, checked_at = excluded.checked_at
      returning (select count(*) from member m where m."organizationId" = ${organization})::text as count`;
    return (yield* Schema.decodeUnknownEffect(Live)(rows))[0]?.count;
  });

export const recordSeatPlan = (organization: OrganizationId, seatPlan: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into cloud_billing_seats (organization_id, seat_plan)
        select id, ${seatPlan} from organization where id = ${organization}
      on conflict (organization_id) do update set seat_plan = excluded.seat_plan`;
  });

export const recordNoPlan = (organization: OrganizationId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ended = yield* sql`update cloud_billing_seats
      set synced_count = null, seat_plan = false, checked_at = now()
      where organization_id = ${organization} and synced_count is not null
        and ${organizationPresent(sql, organization)}
      returning organization_id`;
    if (ended.length > 0) return true;
    yield* sql`insert into cloud_billing_seats (organization_id, seat_plan, checked_at)
        select id, false, now() from organization where id = ${organization}
          and ${organizationPresent(sql, organization)}
      on conflict (organization_id) do update set seat_plan = false, checked_at = excluded.checked_at
        where cloud_billing_seats.synced_count is null`;
    return false;
  });

export const seatReconcileCandidates = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`select o.id as organization from organization o
      left join cloud_billing_seats s on s.organization_id = o.id
      where ${organizationPresent(sql, sql`o.id`)} and (s.organization_id is null or s.seat_plan
        or s.synced_count is distinct from (select count(*) from member m where m."organizationId" = o.id))`;
  return yield* Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({ organization: OrganizationId })),
  )(rows);
});

const maximumPasses = 3;

export type SeatBalance = "no plan" | { readonly usage: number; readonly seatPlan: boolean };

export const syncSeats = <E, R>(
  organization: OrganizationId,
  mode: "changed" | "verify",
  billing: {
    readonly read: Effect.Effect<SeatBalance, E, R>;
    readonly update: (count: number) => Effect.Effect<void, E, R>;
    readonly noPlan: Effect.Effect<void, E, R>;
    readonly failed: Effect.Effect<never, E>;
    readonly database: <A, X>(
      work: Effect.Effect<A, X, SqlClient.SqlClient>,
    ) => Effect.Effect<A, E>;
  },
) =>
  Effect.gen(function* () {
    const seats = billing.database(seatCounts(organization));
    const first = yield* seats;
    if (first === undefined) return yield* billing.failed;
    if (!first.present || (mode === "changed" && first.synced === first.count)) return;
    let count = first.count;
    for (let pass = 0; pass < maximumPasses; pass++) {
      const balance = yield* billing.read;
      if (balance === "no plan" || balance.usage !== count) {
        if ((yield* seats)?.present !== true) return;
        if (balance === "no plan") return yield* billing.noPlan;
        yield* billing.update(count);
      }
      const live = yield* billing.database(recordSeats(organization, count, balance.seatPlan));
      if (live === undefined || live === count) return;
      count = live;
    }
    return yield* billing.failed;
  });

export const reconcileSeats = <E extends JobError, R>(
  organizations: ReadonlyArray<OrganizationId>,
  sync: (organization: OrganizationId) => Effect.Effect<void, E, R>,
  report: (unchecked: ReadonlyArray<OrganizationId>) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const failures: Array<{ readonly organization: OrganizationId; readonly error: E }> = [];
    yield* Effect.forEach(
      organizations,
      (organization) =>
        sync(organization).pipe(
          Effect.catch((error) => Effect.sync(() => void failures.push({ organization, error }))),
        ),
      { concurrency: 4, discard: true },
    );
    if (failures.length > 0) yield* report(failures.map((failure) => failure.organization));
    return jobUnits(
      organizations.length,
      failures.map((failure) => failure.error),
    );
  });

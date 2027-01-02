import { Duration, Effect, Schema } from "effect";
import type { SqlClient, Statement } from "effect/sql";
import { organizationOwner, type OrganizationId } from "../contracts/organization.ts";
import {
  HeldOrganization,
  OrganizationRemovalRecord,
  OrganizationRemovalUnavailable,
  OrganizationRemovals,
  organizationHoldPeriod,
  restartableRemoval,
} from "../contracts/organization-removal.ts";
import {
  clearOrganizationHistory,
  deleteOrganizationRecord,
  longestHistoryTurn,
} from "./organization-history.ts";

const unavailable = () => new OrganizationRemovalUnavailable();

export const organizationPresent = (
  sql: SqlClient.SqlClient,
  organization: OrganizationId | Statement.Fragment,
) =>
  sql`not exists (select 1 from hosted_organization_removal removal
    where removal.organization_id = ${organization})`;

export const ownerPresent = (sql: SqlClient.SqlClient, owner: string) =>
  sql`not exists (select 1 from hosted_organization_removal removal
    where 'organization:' || removal.organization_id = ${owner})`;

const ownedBy = (
  sql: SqlClient.SqlClient,
  organization: OrganizationId | Statement.Fragment,
  user: string,
) =>
  sql`member."organizationId" = ${organization} and member."userId" = ${user} and member.role = 'owner'`;

const Row = Schema.Struct({
  organization_id: OrganizationRemovalRecord.fields.organization,
  instance_id: OrganizationRemovalRecord.fields.instance,
  status: OrganizationRemovalRecord.fields.status,
  logo: OrganizationRemovalRecord.fields.logo,
});
const Removed = Schema.Array(Schema.Struct({ organization_id: Row.fields.organization_id }));
const decodeAll = (rows: unknown) =>
  Schema.decodeUnknownEffect(Schema.Array(Row))(rows).pipe(
    Effect.mapError(unavailable),
    Effect.map((decoded) =>
      decoded.map((row) => ({
        organization: row.organization_id,
        instance: row.instance_id,
        status: row.status,
        logo: row.logo,
      })),
    ),
  );
const decode = (rows: unknown) => Effect.map(decodeAll(rows), ([record]) => record ?? null);

const readRecord = (sql: SqlClient.SqlClient, organization: OrganizationId) =>
  sql`select organization_id, instance_id, status, logo from hosted_organization_removal
    where organization_id = ${organization}`.pipe(
    Effect.mapError(unavailable),
    Effect.flatMap(decode),
  );

const beginRemoval = (sql: SqlClient.SqlClient, organization: OrganizationId, instance: string) =>
  sql`insert into hosted_organization_removal (organization_id, instance_id)
    values (${organization}, ${instance})
    on conflict (organization_id) do nothing`.pipe(
    Effect.mapError(unavailable),
    Effect.andThen(readRecord(sql, organization)),
    Effect.flatMap((record) =>
      record === null || record.status === "held" || record.status === "erasing"
        ? Effect.fail(unavailable())
        : Effect.succeed(record),
    ),
  );

const eraseHold = (
  sql: SqlClient.SqlClient,
  organization: OrganizationId,
  owner: string,
  only: Statement.Fragment,
) =>
  sql`update hosted_organization_removal
    set status = 'erasing', instance_id = ${restartableRemoval(organization)}, erase_at = now()
    from member
    where organization_id = ${organization} and status = 'held'
      and ${ownedBy(sql, organization, owner)} and ${only}
    returning organization_id, instance_id, status, logo`.pipe(
    Effect.mapError(unavailable),
    Effect.flatMap(decode),
  );

// external: a hold ends only once its last owner's account is gone, because deleting the account can still fail.
export const eraseHoldsWithoutOwner = (sql: SqlClient.SqlClient) =>
  sql`update hosted_organization_removal removal
    set status = 'erasing', instance_id = 'restartable-' || organization_id,
      erase_at = now()
    where status = 'held' and not exists (select 1 from member
      where member."organizationId" = removal.organization_id and member.role = 'owner')`.pipe(
    Effect.asVoid,
  );

const Erases = Schema.Tuple([Schema.Struct({ begun: Schema.Int, due: Schema.Int })]);

export const erasesNow = (sql: SqlClient.SqlClient) =>
  sql`select
      count(*) filter (where (status <> 'held' and coalesce(erase_at, started_at)
          > now() - interval '1 hour')
        or (status = 'held' and not owned))::int as begun,
      count(*) filter (where status = 'held' and owned and erase_at <= now() and started_at
        <= now() - ${Duration.toMillis(organizationHoldPeriod)} * interval '1 millisecond')::int as due
    from (select *, status = 'held' and exists (select 1 from member
        where member."organizationId" = removal.organization_id and member.role = 'owner') as owned
      from hosted_organization_removal removal) removal`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Erases)),
    Effect.map(([erases]) => erases),
  );

const dueHoldsPerDay = 100;
// external: after a pause or an outage many are due at once, and erasing them all would trip the stop.
const dueHoldsPerHour = 5;

// external: erasing stops by itself once more than `within` erases of any kind have begun within an hour, so the due ones only take the room that is left.
export const eraseDueHolds = (sql: SqlClient.SqlClient, within: number) =>
  Effect.gen(function* () {
    const full = sql`${Duration.toMillis(organizationHoldPeriod)} * interval '1 millisecond'`;
    // external: two runs of the job that overlap would each take a whole day's number.
    const [turn] =
      yield* sql`select pg_try_advisory_xact_lock(hashtext('erase-due-holds')) as mine`;
    if (turn?.mine !== true) return;
    const { begun } = yield* erasesNow(sql);
    yield* sql`update hosted_organization_removal
      set status = 'erasing', instance_id = 'restartable-' || organization_id, erase_at = now()
      where status = 'held' and erase_at <= now() and started_at <= now() - ${full}
        and organization_id in (select due.organization_id from hosted_organization_removal due
          where due.status = 'held' and due.erase_at <= now() and due.started_at <= now() - ${full}
          order by due.erase_at, due.organization_id
          limit (select greatest(0, least(${within - begun}::bigint, ${dueHoldsPerDay} - count(*),
              ${dueHoldsPerHour} - count(*) filter (where taken.erase_at > now() - interval '1 hour')))
            from hosted_organization_removal taken
            where (taken.status = 'erasing' or taken.finished_at > now() - interval '24 hours')
              and taken.erase_at >= taken.started_at + ${full}))`;
  }).pipe(sql.withTransaction);

export const erasesOverADayLate = (sql: SqlClient.SqlClient) =>
  sql`select organization_id from hosted_organization_removal
    where (status in ('held', 'erasing') or finished_at > now() - interval '25 hours')
      and least(erase_at, started_at
      + ${Duration.toMillis(organizationHoldPeriod)} * interval '1 millisecond')
      < coalesce(finished_at, now()) - interval '1 day'
    order by started_at, organization_id`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Removed)),
    Effect.map((rows) => rows.map((row) => row.organization_id)),
  );

export const organizationsWithoutOwner = (sql: SqlClient.SqlClient) =>
  sql`select member."organizationId" as organization_id from member
    where not exists (select 1 from hosted_organization_removal removal
      where removal.organization_id = member."organizationId" and removal.status <> 'held')
    group by member."organizationId" having count(*) filter (where member.role = 'owner') = 0
    order by member."organizationId"`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Removed)),
    Effect.map((rows) => rows.map((row) => row.organization_id)),
  );

export const makeOrganizationRemovals = (
  database: Effect.Effect<SqlClient.SqlClient, OrganizationRemovalUnavailable>,
  historyTurn: Duration.Input = longestHistoryTurn,
) => {
  const read = (organization: OrganizationId) =>
    Effect.flatMap(database, (sql) => readRecord(sql, organization));
  return {
    tombstones: (organization: OrganizationId) =>
      Effect.map(read(organization), (record) => record !== null),
    removed: (
      organizations: ReadonlyArray<OrganizationId>,
    ): Effect.Effect<ReadonlySet<OrganizationId>, OrganizationRemovalUnavailable> =>
      organizations.length === 0
        ? Effect.succeed(new Set<OrganizationId>())
        : database.pipe(
            Effect.flatMap(
              (sql) =>
                sql`select organization_id from hosted_organization_removal where ${sql.in("organization_id", organizations)}`,
            ),
            Effect.mapError(unavailable),
            Effect.flatMap((rows) =>
              Schema.decodeUnknownEffect(Removed)(rows).pipe(Effect.mapError(unavailable)),
            ),
            Effect.map((rows) => new Set(rows.map((row) => row.organization_id))),
          ),
    removals: OrganizationRemovals.of({
      read,
      begin: (organization, instance) =>
        Effect.flatMap(database, (sql) => beginRemoval(sql, organization, instance)),
      beginForLastOwner: (owner, organizations) =>
        Effect.gen(function* () {
          const sql = yield* database;
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              const begun = yield* Effect.forEach(organizations, (organization) =>
                beginRemoval(sql, organization, restartableRemoval(organization)),
              );
              const left = yield* sql`select 1 from member
                where member."userId" = ${owner} and member.role = 'owner'
                  and not exists (select 1 from member other
                    where other."organizationId" = member."organizationId"
                      and other.role = 'owner' and other."userId" <> member."userId")
                  and not exists (select 1 from hosted_organization_removal removal
                    where removal.organization_id = member."organizationId")
                limit 1`;
              if (left.length > 0) return yield* unavailable();
              return begun;
            }),
          );
        }).pipe(Effect.mapError(unavailable)),
      beginWithoutOwner: (organizations) =>
        organizations.length === 0
          ? Effect.succeed([])
          : database.pipe(
              Effect.flatMap(
                (sql) => sql`insert into hosted_organization_removal (organization_id, instance_id)
                  select id, 'restartable-' || id from organization
                    where ${sql.in("id", organizations)} and not exists (select 1 from member
                      where member."organizationId" = organization.id and member.role = 'owner')
                  on conflict (organization_id) do nothing
                  returning organization_id, instance_id, status, logo`,
              ),
              Effect.mapError(unavailable),
              Effect.flatMap(decodeAll),
            ),
      hold: (organization, { by, period }) =>
        Effect.gen(function* () {
          const sql = yield* database;
          const instance = yield* Effect.sync(() => `${organization}-${crypto.randomUUID()}`);
          yield* sql`insert into hosted_organization_removal
            (organization_id, instance_id, status, erase_at, removed_by)
            select ${organization}, ${instance}, 'held',
              now() + ${Duration.toMillis(period)} * interval '1 millisecond', member."userId"
            from member where ${ownedBy(sql, organization, by ?? "")}
            on conflict (organization_id) do nothing`;
          const record = yield* read(organization);
          return record?.status === "held" ? record : yield* unavailable();
        }).pipe(Effect.mapError(unavailable)),
      heldFor: (owner) =>
        database.pipe(
          Effect.flatMap(
            (sql) =>
              sql`select organization.id, organization.name, organization.slug,
                  removal.instance_id as deletion,
                  removal.started_at as "removedAt", removal.erase_at as "eraseAt"
                from hosted_organization_removal removal
                join organization on organization.id = removal.organization_id
                join member on ${ownedBy(sql, sql`organization.id`, owner)}
                where removal.status = 'held' order by removal.erase_at, organization.id`,
          ),
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(HeldOrganization))),
          Effect.mapError(unavailable),
        ),
      // external: the lock waits for an open account deletion, so nobody restores what they no longer own.
      restore: (organization, { owner, deletion }) =>
        database.pipe(
          Effect.flatMap(
            (sql) =>
              sql`delete from hosted_organization_removal
                using (select 1 from member where ${ownedBy(sql, organization, owner)} for share) owned
                where organization_id = ${organization} and status = 'held'
                  and instance_id = ${deletion}
                returning organization_id`,
          ),
          Effect.mapError(unavailable),
          Effect.map((rows) => rows.length > 0),
        ),
      erase: (organization, { owner, deletion }) =>
        Effect.flatMap(database, (sql) =>
          eraseHold(sql, organization, owner, sql`instance_id = ${deletion}`),
        ),
      clearHistory: (organization, position) =>
        database.pipe(
          Effect.flatMap((sql) =>
            clearOrganizationHistory(sql, organization, historyTurn, position),
          ),
          Effect.mapError(unavailable),
        ),
      deleteRecord: (organization) =>
        database.pipe(
          Effect.flatMap((sql) => deleteOrganizationRecord(sql, organization)),
          Effect.mapError(unavailable),
        ),
      recordLogo: (organization, logo) =>
        database.pipe(
          Effect.flatMap(
            (sql) =>
              sql`update hosted_organization_removal set logo = ${logo} where organization_id = ${organization}`,
          ),
          Effect.mapError(unavailable),
          Effect.asVoid,
        ),
      finish: (organization) =>
        database.pipe(
          Effect.flatMap((sql) =>
            sql.withTransaction(
              Effect.gen(function* () {
                // external: the lock waits for a data step's open write, which this delete could not see.
                yield* sql`lock table private_hosted_data_step_items in share row exclusive mode`;
                yield* sql`delete from private_hosted_data_step_items where owner = ${organizationOwner(organization)}`;
                yield* sql`update hosted_organization_removal set status = 'done', finished_at = now()
                  where organization_id = ${organization}`;
              }),
            ),
          ),
          Effect.mapError(unavailable),
          Effect.asVoid,
        ),
    }),
  };
};

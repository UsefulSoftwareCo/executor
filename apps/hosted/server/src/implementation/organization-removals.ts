import { Duration, Effect, Schema } from "effect";
import type { SqlClient, Statement } from "effect/sql";
import { organizationOwner, type OrganizationId } from "../contracts/organization.ts";
import {
  OrganizationRemovalRecord,
  OrganizationRemovalUnavailable,
  OrganizationRemovals,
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

const Row = Schema.Struct({
  organization_id: OrganizationRemovalRecord.fields.organization,
  instance_id: OrganizationRemovalRecord.fields.instance,
  status: OrganizationRemovalRecord.fields.status,
  logo: OrganizationRemovalRecord.fields.logo,
});
const Removed = Schema.Array(Schema.Struct({ organization_id: Row.fields.organization_id }));
const decode = (rows: unknown) =>
  Schema.decodeUnknownEffect(Schema.Array(Row))(rows).pipe(
    Effect.mapError(unavailable),
    Effect.map(
      (decoded) =>
        decoded.map((row) => ({
          organization: row.organization_id,
          instance: row.instance_id,
          status: row.status,
          logo: row.logo,
        }))[0] ?? null,
    ),
  );

export const makeOrganizationRemovals = (
  database: Effect.Effect<SqlClient.SqlClient, OrganizationRemovalUnavailable>,
  historyTurn: Duration.Input = longestHistoryTurn,
) => {
  const read = (organization: OrganizationId) =>
    database.pipe(
      Effect.flatMap(
        (sql) =>
          sql`select organization_id, instance_id, status, logo from hosted_organization_removal where organization_id = ${organization}`,
      ),
      Effect.mapError(unavailable),
      Effect.flatMap(decode),
    );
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
        database.pipe(
          Effect.flatMap(
            (sql) =>
              sql`insert into hosted_organization_removal (organization_id, instance_id)
                values (${organization}, ${instance})
                on conflict (organization_id) do nothing`,
          ),
          Effect.mapError(unavailable),
          Effect.andThen(read(organization)),
          Effect.flatMap((record) =>
            record === null || record.status === "held" || record.status === "erasing"
              ? Effect.fail(unavailable())
              : Effect.succeed(record),
          ),
        ),
      hold: (organization, { by, period }) =>
        Effect.gen(function* () {
          const sql = yield* database;
          const instance = yield* Effect.sync(() => `${organization}-${crypto.randomUUID()}`);
          yield* sql`insert into hosted_organization_removal
            (organization_id, instance_id, status, erase_at, removed_by)
            values (${organization}, ${instance}, 'held',
              now() + ${Duration.toMillis(period)} * interval '1 millisecond', ${by ?? null})
            on conflict (organization_id) do nothing`;
          const record = yield* read(organization);
          return record?.status === "held" ? record : yield* unavailable();
        }).pipe(Effect.mapError(unavailable)),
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

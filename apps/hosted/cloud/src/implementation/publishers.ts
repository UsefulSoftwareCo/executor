import {
  OrganizationId,
  organizationOwner,
  publishingScope,
  publishingSlug,
} from "@executor-js/hosted-server/organization";
import { OwnerId, RegistryError } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

export interface Publishers {
  readonly owner: (scope: string) => Effect.Effect<OwnerId | null, RegistryError>;
  readonly hold: (scope: string) => Effect.Effect<OwnerId | null, RegistryError>;
  readonly scopes: (
    owners: ReadonlyArray<OwnerId>,
  ) => Effect.Effect<ReadonlyMap<OwnerId, string>, RegistryError>;
}

const Organization = Schema.Struct({ id: OrganizationId, slug: Schema.String });
const ownerPrefix = "organization:";

export const organizationPublishers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const read = <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Organization))),
      Effect.mapError(() => new RegistryError({ reason: "storage" })),
    );
  const present = sql`not exists (select 1 from hosted_organization_removal r where r.organization_id = o.id)`;
  const owner = (scope: string, hold: boolean) =>
    Effect.gen(function* () {
      const slug = publishingSlug(scope);
      if (slug === undefined) return null;
      const [row] = yield* read(
        hold
          ? sql`select o.id, o.slug from organization o where o.slug = ${slug} and ${present} for share of o`
          : sql`select o.id, o.slug from organization o where o.slug = ${slug} and ${present}`,
      );
      return row === undefined ? null : organizationOwner(row.id);
    });
  return {
    owner: (scope) => owner(scope, false),
    hold: (scope) => owner(scope, true),
    scopes: (owners) =>
      Effect.gen(function* () {
        const ids = owners.flatMap((owner) =>
          owner.startsWith(ownerPrefix) ? [owner.slice(ownerPrefix.length)] : [],
        );
        if (ids.length === 0) return new Map<OwnerId, string>();
        const rows = yield* read(
          sql`select o.id, o.slug from organization o where o.id in ${sql.in(ids)} and ${present}`,
        );
        return new Map(rows.map((row) => [organizationOwner(row.id), publishingScope(row.slug)]));
      }),
  } satisfies Publishers;
});

import { expect } from "@effect/vitest";
import { OrganizationId, OrganizationSlug } from "@executor-js/hosted-server/organization";
import { property, tests } from "@executor-js/lab";
import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  migrateAppDomainRecords,
  writeAppDomainRecords,
} from "../src/implementation/app-domain-records.ts";
import { scratchPostgres } from "../testing/scratch-postgres.ts";
import declarations from "./app-domain-records.verifies.ts";

const organization = (n: number) => OrganizationId.make(`organization-${n}`);

const observed = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    organization: organization(index + 1),
    slug: OrganizationSlug.make(`team-${index + 1}`),
    status: "ready" as const,
  }));

const makeOrganizations = (count: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`insert into organization
      select 'organization-' || n from generate_series(1, ${count}::int) n`;
    yield* migrateAppDomainRecords;
  });

const saved = (checkedAt: DateTime.Utc) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* sql<{ readonly n: number }>`select count(*)::int as n
      from cloud_app_domain
      where checked_at = ${DateTime.toDateUtc(checkedAt)}::timestamptz and status = 'ready'
        and slug = replace(organization_id, 'organization-', 'team-')`;
    return found?.n;
  });

const first = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
const second = DateTime.makeUnsafe("2026-01-01T00:05:00Z");

tests(declarations, {
  "any-number-of-organizations-is-saved": property(
    {},
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeOrganizations(40_000);
        yield* sql`delete from organization where id = ${organization(20_000)}`;
        const outcomes = [
          yield* Effect.exit(writeAppDomainRecords(observed(40_000), first)),
          yield* Effect.exit(writeAppDomainRecords(observed(40_000), second)),
        ];
        expect({ outcomes: outcomes.map(({ _tag }) => _tag), saved: yield* saved(second) }).toEqual(
          { outcomes: ["Success", "Success"], saved: 39_999 },
        );
      }).pipe(Effect.provide(scratchPostgres), TestClock.withLive),
    { runs: 1 },
  ),
  "a-refused-group-leaves-the-others-saved": property(
    { refused: Schema.Int.check(Schema.isBetween({ minimum: 10_000, maximum: 20_000 })) },
    ({ refused }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* makeOrganizations(32_000);
        yield* sql.unsafe(`alter table cloud_app_domain
          add constraint refused check (organization_id <> '${organization(refused)}')`);
        const run = yield* Effect.exit(writeAppDomainRecords(observed(32_000), first));
        expect(run._tag).toBe("Failure");
        const kept = yield* saved(first);
        expect(kept).toBeGreaterThanOrEqual(31_000);
        expect(kept).toBeLessThan(32_000);

        yield* sql`alter table cloud_app_domain drop constraint refused`;
        yield* writeAppDomainRecords(observed(32_000), second);
        expect(yield* saved(second)).toBe(32_000);
      }).pipe(Effect.provide(scratchPostgres), TestClock.withLive),
    { runs: 1 },
  ),
});

import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { OrganizationId, OrganizationSlug } from "@executor-js/hosted-server/organization";
import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import {
  AppDomainDatabase,
  hasFlatAddresses,
  migrateAppDomainRecords,
  teamsWithDomains,
  writeAppDomainRecords,
} from "../src/implementation/app-domain-records.ts";
import { recordedTeams } from "../src/implementation/app-domain-stack.ts";
import declarations from "./flat-app-addresses.verifies.ts";

const team = (id: string, slug: string) => ({
  id: OrganizationId.make(id),
  slug: OrganizationSlug.make(slug),
});

tests(declarations, {
  "chosen-by-organization": property(
    {},
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table organization (id text primary key, slug text not null unique)`;
        yield* migrateAppDomainRecords;
        yield* sql`insert into organization values
          ('kept', 'kept'), ('renamed', 'before'), ('returned', 'home'), ('unwritten', 'unwritten')`;
        const pass = (enabled: boolean, records: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const journal = new Map(records.map((slug) => [`team-${slug}`, {}]));
            const teams = yield* teamsWithDomains(enabled, recordedTeams(journal));
            return teams.map(({ slug }) => slug as string).sort();
          });
        const flat = (enabled: boolean, id: string, slug: string) =>
          hasFlatAddresses(enabled)(team(id, slug)).pipe(
            Effect.provideService(AppDomainDatabase, Effect.succeed(sql)),
          );
        yield* writeAppDomainRecords(
          [team("kept", "kept"), team("renamed", "before"), team("returned", "home")].map(
            ({ id, slug }) => ({ organization: id, slug, status: "ready" as const }),
          ),
          DateTime.makeUnsafe(0),
        );
        const records = ["kept", "before", "home", "unwritten"];
        expect(yield* pass(true, records)).toEqual(["before", "home", "kept", "unwritten"]);

        yield* sql`insert into organization values ('new', 'new')`;
        yield* sql`update organization set slug = 'after' where id = 'renamed'`;
        yield* sql`update organization set slug = 'away' where id = 'returned'`;
        for (const [id, slug, expected] of [
          ["kept", "kept", false],
          ["new", "new", true],
          ["renamed", "after", true],
          ["returned", "away", true],
        ] as const) {
          expect(yield* flat(true, id, slug), id).toBe(expected);
          expect(yield* flat(false, id, slug), id).toBe(false);
        }
        expect(yield* pass(true, records)).toEqual(["kept", "unwritten"]);
        expect(yield* pass(true, []), "a lost journal").toEqual(["kept"]);

        yield* sql`update organization set slug = 'home' where id = 'returned'`;
        expect(yield* flat(true, "returned", "home")).toBe(true);
        expect(yield* pass(true, ["kept", "unwritten"])).toEqual(["kept", "unwritten"]);

        expect(yield* pass(false, ["kept"])).toEqual(["after", "home", "kept", "new", "unwritten"]);
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 1 },
  ),
});

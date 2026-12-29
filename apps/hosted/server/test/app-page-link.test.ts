import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { makeExecutorStorage } from "@executor-js/sdk/core";
import { Effect, Result, Tracer } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { hostedAppsHostAccountRules } from "../src/apps-host-accounts.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import declarations from "./app-page-link.verifies.ts";

const appsOwnedBy = (owners: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* sql`create table organization (id text primary key, slug text not null)`;
    yield* migrateOrganizationRemovals;
    yield* sql`insert into organization values ('org_here', 'here'), ('org_elsewhere', 'elsewhere')`;
    for (const [app, owner] of Object.entries(owners))
      yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
        values (${app}, ${`code_${app}`}, ${owner}, ${app}, now(), ${app})`;
    return { sql, link: hostedAppsHostAccountRules(sql).appPage("https://dashboard.test") };
  });

interface PlanNode {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Actual Rows": number;
  readonly "Rows Removed by Filter"?: number;
  readonly Plans?: ReadonlyArray<PlanNode>;
}
interface Explained {
  readonly "QUERY PLAN": ReadonlyArray<{ readonly Plan: PlanNode }>;
}
const nodes = (plan: PlanNode): ReadonlyArray<PlanNode> => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

tests(declarations, {
  "names-the-owning-organization": property(
    {},
    () =>
      Effect.gen(function* () {
        const { link } = yield* appsOwnedBy({
          app_here: "organization:org_here",
          app_elsewhere: "organization:org_elsewhere",
        });
        expect(yield* Effect.result(link("app_here"))).toEqual(
          Result.succeed("https://dashboard.test/org/here/apps/app_here"),
        );
        expect(yield* Effect.result(link("app_elsewhere"))).toEqual(
          Result.succeed("https://dashboard.test/org/elsewhere/apps/app_elsewhere"),
        );
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 1 },
  ),
  "needs-an-owning-organization": property(
    {},
    () =>
      Effect.gen(function* () {
        const owners = {
          app_gone: "organization:org_gone",
          app_user: "user:12345678org_here",
          app_case: "Organization:org_here",
          app_bare: "org_here",
        };
        const { link } = yield* appsOwnedBy(owners);
        for (const [app, owner] of [...Object.entries(owners), ["app_unknown", "no app"]] as const)
          expect(yield* Effect.result(link(app)), owner).toMatchObject({
            _tag: "Failure",
            failure: { _tag: "StorageError" },
          });
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 1 },
  ),
  "reads-one-organization": property(
    {},
    () =>
      Effect.gen(function* () {
        const { sql, link } = yield* appsOwnedBy({ app_here: "organization:org_here" });
        yield* sql`insert into organization
          select 'org_' || i, 'slug-' || i from generate_series(1, 2000) i`;
        yield* sql`analyze organization`;
        const spans: Array<Tracer.NativeSpan> = [];
        yield* link("app_here").pipe(
          Effect.withTracer(
            Tracer.make({
              span: (options) => {
                const span = new Tracer.NativeSpan(options);
                spans.push(span);
                return span;
              },
            }),
          ),
        );
        const sent = spans.flatMap((span) => {
          const text = span.attributes.get("db.query.text");
          return typeof text === "string" ? [text] : [];
        });
        expect(sent).toHaveLength(1);
        yield* sql.unsafe(`prepare link(text) as ${sent[0]}`);
        yield* sql`set plan_cache_mode = force_generic_plan`;
        const explained = yield* sql.unsafe<Explained>(
          "explain (analyze, format json) execute link('app_here')",
        );
        expect(
          explained
            .flatMap((row) => row["QUERY PLAN"].flatMap(({ Plan }) => nodes(Plan)))
            .filter((node) => node["Relation Name"] === "organization")
            .map((node) => ({
              scan: node["Node Type"],
              rows: node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0),
            })),
        ).toEqual([{ scan: "Index Scan", rows: 1 }]);
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 1 },
  ),
});

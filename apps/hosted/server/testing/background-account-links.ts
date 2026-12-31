import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import { hostedResourceLifecycle } from "../src/implementation/resource-lifecycle.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";

const here = "org_here";
const elsewhere = "org_elsewhere";

const linkedToAppAndAda: ReadonlyArray<{
  readonly name: string;
  readonly holder: string;
  readonly provider?: "earlier";
  readonly organization?: string;
}> = [
  { name: "outdated", provider: "earlier", holder: "ada" },
  { name: "current", holder: "ada" },
  { name: "removed", holder: "ada" },
  { name: "colleagues", holder: "bob" },
  { name: "departed", holder: "cleo" },
  { name: "elsewhere", holder: "ada", organization: elsewhere },
];

export const hostedAccountLinks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { executor, connect, disconnect, chosen } = yield* backgroundApps({
    owner: `organization:${here}`,
    storage: yield* openBackgroundStorage,
  });
  yield* sql`create table organization (id text primary key)`;
  yield* sql`create table "user" (id text primary key)`;
  yield* sql`create table member (id text primary key, "organizationId" text not null,
    "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
  yield* migrateGroups;
  yield* migrateResourceAccess;
  yield* migrateOrganizationRemovals;
  yield* migrateAppAccountLinks;
  yield* migratePersonalAccounts;
  yield* sql`insert into organization values (${here}), (${elsewhere})`;
  yield* sql`insert into "user" values ('ada'), ('bob'), ('cleo')`;
  yield* sql`insert into member values ('mem_ada', ${here}, 'ada', 'member'),
    ('mem_bob', ${here}, 'bob', 'owner'), ('mem_ada_elsewhere', ${elsewhere}, 'ada', 'owner'),
    ('mem_cleo_elsewhere', ${elsewhere}, 'cleo', 'member')`;
  for (const [index, account] of linkedToAppAndAda.entries()) {
    const { name, holder, provider = "current", organization = here } = account;
    yield* connect(name, { provider, owner: `organization:${organization}` });
    yield* sql`insert into hosted_account_access
      (account_id, organization_id, kind, personal_user_id)
      values (${accountOf(name)}, ${organization}, 'personal', ${holder})`;
    for (const [requirement, subject] of [
      ["team", null],
      ["own", "ada"],
    ] as const)
      yield* sql`insert into hosted_app_account_links
        (app, requirement, subject, account, linked_by, created_at)
        values (${backgroundApp}, ${requirement}, ${subject}, ${accountOf(name)}, 'ada',
          ${new Date(index)})`;
  }
  yield* disconnect("removed");
  const lifecycle = yield* hostedResourceLifecycle;
  yield* lifecycle.attach(executor);
  return {
    app: yield* lifecycle.hooks.appLinks({ app: backgroundApp }),
    ada: yield* lifecycle.hooks.userLinks({ app: backgroundApp, subject: "ada" }),
    chosen: yield* chosen(lifecycle.hooks, { actor: "ada" }),
  };
}).pipe(Effect.provide(backgroundDatabase));

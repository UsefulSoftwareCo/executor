import { createDataStepJournal, runDataSteps } from "@executor-js/app-management/data-steps";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  AppId,
  createExecutor,
  OwnerId,
  ProviderId,
  runtimeAdapter,
  SourceFiles,
  VersionId,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { writeVersionSource } from "../../../../packages/sdk/src/implementation/version-source.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
  undeployedApp,
  versionOf,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { managedKeyName } from "../src/contracts/api-keys.ts";
import type { HostedApiDocument } from "../src/contracts/api.ts";
import { CurrentUserId } from "../src/contracts/auth.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { OrganizationId } from "../src/contracts/organization.ts";
import { OrganizationDefaults } from "../src/contracts/organization-defaults.ts";
import { ScheduleWakeup } from "../src/contracts/schedules.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { changedExecutorAppLinksStep } from "../src/implementation/changed-executor-app-links.ts";
import { followResourceOrigin } from "../src/implementation/executor-app-origin.ts";
import { suppliedByExecutor } from "../src/implementation/executor-app-links.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { organizationDefaults } from "../src/implementation/organization-defaults.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import { migrateProvisioning } from "../src/implementation/provisioning-schema.ts";
import {
  drainProvisioning,
  provision,
  type ProvisioningServices,
} from "../src/implementation/provisioning.ts";
import { hostedResourceLifecycle } from "../src/implementation/resource-lifecycle.ts";
import { resourceAuthorityForLinks } from "../src/implementation/resource-policy.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";

const organization = OrganizationId.make("org_here");
const owner = OwnerId.make(`organization:${organization}`);
const provider = ProviderId.make("prv_executor");
const definition = {
  name: "Executor",
  auth: {
    apiKey: {
      type: "secrets",
      label: "Executor API key",
      fields: {
        type: "object",
        properties: { token: { type: "string" }, organization: { type: "string" } },
        required: ["token", "organization"],
      },
    },
  },
};

export const serverOrigin = "https://executor.example";
export const earlierOrigin = "http://localhost:4400";
const source = (origin: string, extra = "") =>
  SourceFiles.make([
    { path: "index.ts", content: `export default ${JSON.stringify(origin)};${extra}` },
    { path: "provider.ts", content: `oauth2({ discover: ${JSON.stringify(`${origin}/api`)} })` },
  ]);

export type Person = "ada" | "bob" | "cleo";
export const installed = versionOf(backgroundApp, "active");
export const another = versionOf(backgroundApp, "inactive");
export const update = VersionId.make("dpl_executor_update");

export { undeployedApp };

export const executorAppDatabase = backgroundDatabase;

export const executorAppHost = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { db, storage } = yield* backgroundApps({ owner, storage: yield* openBackgroundStorage });
  yield* sql`create table organization (id text primary key, slug text, metadata text)`;
  yield* sql`create table "user" (id text primary key, name text not null default 'Someone', "emailVerified" boolean not null default true)`;
  yield* sql`create table member (id text primary key, "organizationId" text not null,
    "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
  yield* sql`create table invitation (id text primary key, "organizationId" text not null,
    email text not null, role text, status text not null)`;
  yield* sql`create table apikey (id text primary key, "configId" text, name text, prefix text,
    start text, key text, "referenceId" text, enabled boolean, "rateLimitEnabled" boolean,
    "rateLimitTimeWindow" integer, "rateLimitMax" integer, "requestCount" integer,
    "createdAt" timestamptz, "updatedAt" timestamptz, metadata text)`;
  yield* migrateGroups;
  yield* migrateResourceAccess;
  yield* migrateOrganizationRemovals;
  yield* migrateAppAccountLinks;
  yield* migratePersonalAccounts;
  yield* sql`alter table hosted_account_access alter column kind set default 'personal'`;

  const accounts = {
    service: { scope: "user" as const, provider, definition, cardinality: "one" as const },
  };
  yield* db.create("providers", { id: provider, definition } as never);
  yield* sql`update executor_deployments set requirements = ${JSON.stringify({ accounts })}`;
  yield* db.create("deployments", {
    id: update,
    code: `code_${backgroundApp}`,
    owner,
    build: "bld_any",
    requirements: { accounts },
    createdAt: new Date(0),
    sourceCommit: null,
    fileCount: 1,
  } as never);
  yield* sql`insert into organization (id, metadata) values (${organization}, ${JSON.stringify({
    executorDefaults: { installed: true, app: backgroundApp, deployment: installed },
    executorKeyAccounts: { ada: accountOf("ada"), bob: accountOf("bob") },
  })})`;
  yield* sql`insert into "user" (id) values ('ada'), ('bob'), ('cleo')`;
  yield* sql`insert into member values ('mem_ada', ${organization}, 'ada', 'owner'),
    ('mem_bob', ${organization}, 'bob', 'admin'), ('mem_cleo', ${organization}, 'cleo', 'admin')`;
  yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
    values (${backgroundApp}, ${organization}, null, 'everyone')`;

  const link = (app: string, person: Person, account: string) =>
    sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
      values (${app}, 'service', ${person}, ${accountOf(account)}, ${person})`;
  const save = (person: Person, name: string, keyName: string, marked = false) =>
    Effect.gen(function* () {
      yield* db.create("accounts", {
        id: accountOf(name),
        owner,
        provider,
        method: "apiKey",
        label: name,
        encryptedCredentials: new Uint8Array([1]),
        createdAt: new Date(0),
      } as never);
      yield* sql`insert into hosted_account_access (account_id, organization_id, kind, personal_user_id)
        values (${accountOf(name)}, ${organization}, 'personal', ${person})`;
      yield* sql`insert into apikey (id, name, key, "referenceId", "createdAt", metadata)
        values (${name}, ${keyName}, ${name}, ${person}, ${new Date(0)},
          ${JSON.stringify({ organization, ...(marked ? { executorApp: true } : {}) })})`;
    });
  for (const person of ["ada", "bob"] as const) {
    yield* save(person, person, managedKeyName, person === "ada");
    yield* link(backgroundApp, person, person);
  }
  yield* save("bob", "chosen", "Bob's own");
  yield* sql`insert into apikey (id, name, key, "referenceId", "createdAt", metadata)
    values ('ada-own', ${managedKeyName}, 'ada-own', 'ada', ${new Date(86_400_000)},
      ${JSON.stringify({ organization })})`;

  yield* createDataStepJournal("private_hosted");
  const blobs = memoryBlobStore();
  yield* writeVersionSource(blobs, installed, source(earlierOrigin));
  yield* writeVersionSource(blobs, another, source(earlierOrigin, "export const mine = true;"));
  const lifecycle = yield* hostedResourceLifecycle;
  const executor: Executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs,
    runtime: runtimeAdapter({} as never),
    hooks: lifecycle.hooks,
  } as never);
  yield* lifecycle.attach(executor);

  const activate = (version: VersionId) =>
    executor.apps.activate({ owner, app: backgroundApp, version });
  const defaults = yield* organizationDefaults(
    executor,
    serverOrigin,
    Effect.die(new Error("the app is installed already")) as Effect.Effect<HostedApiDocument>,
  );
  yield* migrateProvisioning;
  const runJob = (id: string, services: ProvisioningServices) =>
    Effect.gen(function* () {
      const exit = yield* provision(id, services).pipe(
        Effect.provideService(OrganizationDefaults, defaults),
        Effect.provideService(ScheduleWakeup, Effect.void),
        Effect.exit,
      );
      const [job] = yield* sql<{ readonly status: string; readonly attempts: number }>`
        select status, attempts from hosted_provisioning where id = ${id}`;
      return { exit, job };
    });
  const addressCheck = followResourceOrigin(
    executor,
    serverOrigin,
    Effect.die("no document"),
    "apply",
  );
  const startServer = (
    check: Effect.Effect<boolean, never, SqlClient.SqlClient> = Effect.succeed(true),
  ) =>
    Effect.gen(function* () {
      const { status } = yield* runDataSteps(
        [changedExecutorAppLinksStep(executor, serverOrigin, yield* check)],
        { journal: "private_hosted", mode: "apply", report: "test", exclusive: true },
      );
      return status;
    });
  const { suppliedVersion } = lifecycle.hooks;
  if (suppliedVersion === undefined) return yield* Effect.die(new Error("no such hook"));
  return {
    memberJob: (person: Person, services: ProvisioningServices) =>
      Effect.andThen(
        sql`insert into hosted_provisioning (id, kind, organization_id, user_id)
          values (${`job-${person}`}, 'member', ${organization}, ${person}) on conflict do nothing`,
        runJob(`job-${person}`, services),
      ),
    billingJob: (services: ProvisioningServices) =>
      Effect.andThen(
        sql`insert into hosted_provisioning (id, kind, organization_id)
          values ('job-billing', 'billing', ${organization}) on conflict do nothing`,
        runJob("job-billing", services),
      ),
    drain: (services: ProvisioningServices) =>
      Effect.gen(function* () {
        yield* sql`update hosted_provisioning set available_at = now()`;
        yield* drainProvisioning(services).pipe(
          Effect.provideService(OrganizationDefaults, defaults),
          Effect.provideService(ScheduleWakeup, Effect.void),
        );
        return yield* sql<{ readonly status: string; readonly attempts: number }>`
          select status, attempts from hosted_provisioning order by id`;
      }),
    use: (person: Person) =>
      Effect.gen(function* () {
        const { access, accounts } = yield* resourceAuthorityForLinks(
          organization,
          person,
          AppId.make(backgroundApp),
        );
        const { user, app } = yield* accounts;
        return {
          canUse: access.canUse,
          own: user.map(({ label }) => label),
          shared: app.map(({ label }) => label),
        };
      }).pipe(Effect.provideService(GroupDatabase, Effect.succeed(sql))),
    teamInstalled: (yes: boolean) =>
      sql`update organization set metadata = jsonb_set(metadata::jsonb, '{executorDefaults,installed}',
        ${String(yes)}::jsonb)::text where id = ${organization}`,
    shareAccount: Effect.gen(function* () {
      yield* sql`update executor_deployments set requirements = ${JSON.stringify({
        accounts: { service: { ...accounts.service, scope: "app" } },
      })} where id = ${another}`;
      yield* sql`delete from hosted_app_account_links where app = ${backgroundApp}`;
      yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
        values (${backgroundApp}, 'service', null, ${accountOf("chosen")}, 'bob')`;
    }),
    supplied: (version: VersionId, app = backgroundApp) =>
      suppliedVersion({ app: { id: app, owner }, version }),
    activate: (person: Person, version: VersionId) =>
      activate(version).pipe(Effect.provideService(CurrentUserId, person)),
    update: (version: VersionId) =>
      activate(version).pipe(suppliedByExecutor, Effect.provideService(CurrentUserId, undefined)),
    setUp: (person: Person) =>
      defaults(organization, { userId: person, name: person }).pipe(
        Effect.provideService(ScheduleWakeup, Effect.void),
      ),
    changedEarlier: Effect.andThen(
      sql`update executor_deployments set source_commit = ${"a".repeat(40)} where id = ${another}`,
      sql`update executor_apps set active_deployment = ${another} where id = ${backgroundApp}`,
    ),
    forgetCommit: sql`update executor_deployments set source_commit = null where id = ${another}`,
    edited: (origin: string, extra = "") =>
      writeVersionSource(blobs, another, source(origin, extra)),
    loseSource: writeVersionSource(blobs, installed, [] as never),
    startServer: startServer(),
    startWithoutAddressCheck: startServer(Effect.succeed(false)),
    startWithFailingAddressCheck: startServer(addressCheck),
    startWithHalfAnAddressCheck: Effect.gen(function* () {
      yield* sql`alter table executor_providers rename to executor_providers_away`;
      const status = yield* startServer(addressCheck);
      yield* sql`alter table executor_providers_away rename to executor_providers`;
      return status;
    }),
    hideAddress: writeVersionSource(blobs, another, [
      { path: "index.ts", content: "export default 1;" },
    ] as never),
    remember: (defaults: Readonly<Record<string, unknown>>, people: ReadonlyArray<Person>) =>
      sql`update organization set metadata = ${JSON.stringify({
        executorDefaults: { installed: true, app: backgroundApp, ...defaults },
        executorKeyAccounts: Object.fromEntries(
          people.map((person) => [person, accountOf(person)]),
        ),
      })}`,
    damageRecord: sql`update organization set metadata = '{"executorDefaults":'`,
    onlyMember: (person: Person) => sql`delete from member where "userId" <> ${person}`,
    accepted: (email: string) =>
      sql`insert into invitation values (${email}, ${organization}, ${email}, 'admin', 'accepted')`,
    linkAgain: (person: Person) => link(backgroundApp, person, person),
    nobodyAccepted: sql`delete from invitation`,
    join: (person: Person) =>
      sql`insert into member values (${`mem_${person}`}, ${organization}, ${person}, 'member')`,
    startOver: Effect.all([
      sql`delete from private_hosted_data_steps`,
      sql`delete from private_hosted_data_step_items`,
    ]),
    allowKeys: sql`drop trigger refuse on apikey`,
    chooseInstead: (person: Person, name: string) =>
      sql`update hosted_app_account_links set account = ${accountOf(name)}
        where app = ${backgroundApp} and subject = ${person}`,
    linkElsewhere: (person: Person) => link(undeployedApp, person, person),
    keepKeys: Effect.gen(function* () {
      yield* sql`create function refuse() returns trigger language plpgsql as
        $$ begin raise exception 'refused'; end $$`;
      yield* sql`create trigger refuse before delete on apikey for each row execute function refuse()`;
    }),
    active: Effect.map(
      sql<{ readonly active: string }>`select active_deployment as active from executor_apps
        where id = ${backgroundApp}`,
      (rows) => rows[0]?.active,
    ),
    links: Effect.gen(function* () {
      const linked = yield* sql<{ readonly subject: string; readonly account: string }>`
        select subject, account from hosted_app_account_links
        where app = ${backgroundApp} order by subject`;
      const keys = yield* sql<{ readonly person: string }>`select "referenceId" as person
        from apikey where name = ${managedKeyName} and id <> 'ada-own' order by person`;
      const own = yield* sql`select id from apikey where id in ('ada-own', 'chosen')`;
      return {
        linked: linked.map((row) => row.subject),
        keys: keys.map((row) => row.person),
        own: own.length,
      };
    }),
  };
});

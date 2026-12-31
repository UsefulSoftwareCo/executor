import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { Effect, Layer, Redacted, Result, Stream } from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import {
  StorageError,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type OwnerId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRegistry, memoryRepositories } from "@executor-js/sdk/testing";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import {
  accountCapabilitiesAnswer,
  accountCapabilityParts,
} from "../../../../packages/apps-host/src/node/account-capabilities.ts";
import {
  endMemberLinks,
  type Doorbell,
} from "../../../../packages/apps-host/src/node/account-events.ts";
import {
  makeNewFormatAccounts,
  onePersonHost,
  type Membership,
} from "../../../../packages/apps-host/src/node/accounts.ts";
import { pagesRoutes } from "../../../../packages/apps-host/src/node/pages.ts";
import { migrateAppsHost } from "../../../../packages/apps-host/src/node/storage-migrations.ts";
import type { AppDescription } from "../../../../packages/apps-next/src/contract.ts";
import { appRuntime } from "../../../../packages/sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { hostedAppsHostAccountRules } from "../src/apps-host-accounts.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";

const organization = "org_lab";
const owner = `organization:${organization}` as OwnerId;

export const ana = "user_ana";
export const ben = "user_ben";
type Person = typeof ana | typeof ben;

export interface Ref {
  readonly name: "one" | "several" | "own";
  readonly owner: { readonly kind: "app" } | { readonly kind: "user"; readonly userId: string };
  readonly accountId?: string;
}
export const one: Ref = { name: "one", owner: { kind: "app" } };
export const several: Ref = { name: "several", owner: { kind: "app" } };

const provider = {
  name: "Ledger",
  auth: {
    key: {
      type: "secrets",
      label: "API key",
      fields: {
        type: "object",
        properties: { api_key: { type: "string" } },
        required: ["api_key"],
      },
    },
  },
} as const;

const description = {
  contractVersion: 1,
  appsVersion: "2.0.0",
  effectVersion: "4.1.4",
  mcp: null,
  accounts: [
    { name: "one", owner: "app", provider },
    { name: "several", owner: "app", many: true, provider },
    { name: "own", owner: "user", provider },
  ],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
} as unknown as AppDescription;

const stubRuntime = {
  name: "runtime.stub",
  loadBuild: () => Effect.die(new Error("The stub runtime keeps no builds")),
  build: () => Effect.die(new Error("The stub runtime builds nothing")),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stub runtime runs nothing")),
};

const doorbell: Doorbell = {
  ring: () => Effect.void,
  connect: () => Effect.void,
  background: () => Effect.void,
};

interface Answer<Value> {
  readonly ok: boolean;
  readonly value: Value;
  readonly error: { readonly reason: string };
}
interface PageAccount {
  readonly name: Ref["name"];
  readonly linkedForYou: boolean;
  readonly links: ReadonlyArray<{ readonly label: string; readonly needsReconnection: boolean }>;
}

const makeOrganization = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  yield* migrateAppsHost;
  yield* sql`create table "user" (id text primary key)`;
  yield* sql`create table organization (id text primary key, slug text not null)`;
  yield* sql`create table member (id text primary key,
    "organizationId" text not null references organization(id) on delete cascade,
    "userId" text not null references "user"(id) on delete cascade,
    role text not null, "createdAt" timestamptz not null default now())`;
  yield* migrateGroups;
  yield* migrateResourceAccess;
  yield* migrateOrganizationRemovals;
  yield* sql`insert into "user" values (${ana}), (${ben})`;
  yield* sql`insert into organization values (${organization}, 'lab')`;
  const join = (person: Person) =>
    sql`insert into member (id, "organizationId", "userId", role)
      values (${`mem_${person}`}, ${organization}, ${person}, 'admin')`;
  yield* join(ana);
  yield* join(ben);

  const rules = hostedAppsHostAccountRules(sql);
  const links = yield* makeNewFormatAccounts({
    sql,
    doorbell,
    subject: Effect.fail(new StorageError()),
    authorize: rules.authorizeLink,
  });
  const executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter((yield* appRuntime(stubRuntime as never)) as never),
    registry: memoryRegistry(),
    hooks: {
      userLinks: () => Effect.succeed([]),
      appLinks: () => Effect.succeed([]),
      sourceActorLost: () => Effect.void,
      appResolving: () => Effect.succeed(new Set()),
      appsResolving: (_owner: unknown, apps: ReadonlyArray<unknown>) =>
        Effect.succeed(apps.map(() => Result.succeed(new Set()))),
      removalResolving: () => Effect.succeed(new Set()),
      accountsResolving: () => Effect.succeed(new Set()),
      connectionCompleting: () => Effect.void,
      appCreated: () => Effect.void,
      appRemoving: () => Effect.void,
      appAccountConnected: () => Effect.void,
      accountCreated: () => Effect.void,
      accountRemoving: () => Effect.void,
      newFormatAccounts: links,
    },
  } as never);

  const app = yield* executor.apps.create({
    owner,
    name: "Ledger",
    files: [
      { path: "index.ts", content: "export default {}" },
      {
        path: "package.json",
        content: JSON.stringify({ type: "module", dependencies: { apps: "2.0.0" } }),
      },
    ],
  } as never);
  yield* sql`insert into apps_host_deployments
    (id, app, owner, build, description, tools, skills, status)
    values ('dpl_ledger', ${app.id}, ${owner}, 'bld_ledger',
      ${JSON.stringify(description)}::jsonb, '[]'::jsonb, '[]'::jsonb, 'active')`;
  yield* sql`insert into apps_host_active (app, deployment) values (${app.id}, 'dpl_ledger')`;
  yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
    values (${app.id}, ${organization}, ${ana}, 'everyone')`;

  let connected = 0;
  const connect = (person: Person, ref: Ref) =>
    Effect.gen(function* () {
      const requirement = yield* links.requirement({ id: app.id, owner }, ref.name);
      if (requirement === undefined || requirement === null)
        return yield* Effect.die(new Error(`the app declares no ${ref.name}`));
      const key = `key-${person}-${(connected += 1)}`;
      const account = yield* executor.managedAccounts.add({
        owner,
        provider: requirement.provider,
        method: "key",
        label: key,
        fields: Redacted.make({ api_key: key }),
      } as never);
      yield* sql`insert into hosted_account_access
        (account_id, organization_id, creator_id, kind, personal_user_id)
        values (${account.id}, ${organization}, ${person}, 'personal', ${person})`;
      const relink = links.linkExisting({
        app: { id: app.id, owner },
        requirement: ref.name,
        account: account.id,
        subject: person,
      });
      yield* relink;
      return { id: account.id as string, key, relink };
    });

  const credentialsRead: Array<string> = [];
  const { brokeredAccounts } = executor;
  const watched = {
    ...executor,
    brokeredAccounts: {
      ...brokeredAccounts,
      resolve: (input: Parameters<typeof brokeredAccounts.resolve>[0]) =>
        Effect.suspend(() => {
          credentialsRead.push(input.account);
          return brokeredAccounts.resolve(input);
        }),
    },
  };

  const hostWith = (members: Membership) => {
    const options = {
      sql,
      executor: watched,
      encryptionKey: Redacted.make("1".repeat(64)),
      accountsUrl: (id: string) => Effect.succeed(`https://executor.test/apps/${id}`),
      members,
      mayUse: rules.mayUse,
      mayStart: rules.mayStart,
    };
    const answer = accountCapabilitiesAnswer(options);
    const ask = <Value>(path: string, body: unknown): Effect.Effect<Answer<Value>> =>
      answer(
        new Request(`http://control.internal/apps/${encodeURIComponent(app.id)}/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      ).pipe(
        Effect.flatMap((response) =>
          response === undefined
            ? Effect.die(new Error("The route did not answer"))
            : Effect.promise((): Promise<Answer<Value>> => response.json()),
        ),
      );
    return {
      token: (account: Ref, delivering?: string): Effect.Effect<string> =>
        Effect.map(
          ask<{ readonly token: string }>("accounts/token", {
            account,
            use: { caller: ben, hostCaller: ben, delivering },
          }),
          (answered) => (answered.ok ? answered.value.token : answered.error.reason),
        ),
      rejected: (account: Ref, token: string) =>
        Effect.map(ask("accounts/rejected", { account, token }), (answered) =>
          answered.ok ? "served" : answered.error.reason,
        ),
      listed: (ref: Ref) =>
        Effect.map(
          ask<{ readonly accounts: ReadonlyArray<{ readonly label: string }> }>("accounts/list", {
            name: ref.name,
            owner: ref.owner,
          }),
          (answered): ReadonlyArray<string> | string =>
            answered.ok
              ? answered.value.accounts.map((account) => account.label)
              : answered.error.reason,
        ),
      owners: (ref: Ref) =>
        Effect.map(
          ask<ReadonlyArray<{ readonly label: string }>>("accounts/owners", { name: ref.name }),
          (answered): ReadonlyArray<string> | string =>
            answered.ok ? answered.value.map((entry) => entry.label) : answered.error.reason,
        ),
      checkFailed: (account: string, message: string) =>
        Effect.map(
          accountCapabilityParts(options).broker.recordProfile(app.id, account, {
            status: "failed",
            kind: "unavailable",
            message,
          }),
          (recorded) => recorded.message,
        ),
      asksForMore: (ref: Ref) =>
        accountCapabilityParts(options).broker.outgrown(app.id, owner, [
          {
            name: ref.name,
            definition: { auth: { oauth: { type: "oauth2", scopes: ["ledger.write"] } } },
          },
        ]),
      startHook: (id: string) => ask("events/start", { id }),
      page: (ref: Ref) =>
        Effect.scoped(
          Effect.gen(function* () {
            const parts = accountCapabilityParts(options);
            const routes = pagesRoutes({
              sql,
              broker: parts.broker,
              settings: parts.settings,
              events: parts.events,
              links,
              background: () => Effect.void,
              access: () =>
                Effect.succeed({
                  userId: ben,
                  seesEveryMember: true,
                  usableAccounts: () => Effect.succeed(new Set<string>()),
                }),
            } as unknown as Parameters<typeof pagesRoutes>[0]);
            const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
            yield* Effect.addFinalizer(() => Effect.promise(dispose));
            const response = yield* Effect.promise(() =>
              handler(
                new Request(
                  `http://dashboard.test/dashboard/api/apps-host/apps/${encodeURIComponent(app.id)}/accounts`,
                ),
              ),
            );
            const body = yield* Effect.promise(
              (): Promise<{ readonly accounts: ReadonlyArray<PageAccount> }> => response.json(),
            );
            const account = body.accounts.find((each) => each.name === ref.name);
            return {
              linked: account?.linkedForYou,
              needsReconnection: (account?.links ?? [])
                .filter((link) => link.needsReconnection)
                .map((link) => link.label),
            };
          }),
        ),
    };
  };

  return {
    credentialsRead,
    connect,
    join,
    leave: (person: Person) =>
      sql`delete from member where "organizationId" = ${organization} and "userId" = ${person}`,
    departureHandled: (person: Person) =>
      Effect.gen(function* () {
        yield* endMemberLinks(sql, doorbell, { owner, member: person });
        for (const left of yield* rules.departedLinks([owner]))
          yield* endMemberLinks(sql, doorbell, left);
      }),
    storedLinks: Effect.map(
      sql`select label from apps_host_account_links where state = 'linked' order by label`,
      (rows) => rows.map((row) => String(row["label"])),
    ),
    unlinkEvents: Effect.map(
      sql`select id, label, last_error from apps_host_account_events
        where kind = 'unlinking' order by seq`,
      (rows) =>
        rows.map((row) => ({
          id: String(row["id"]),
          label: String(row["label"]),
          error: row["last_error"] === null ? null : String(row["last_error"]),
        })),
    ),
    hosted: hostWith(rules.members),
    local: hostWith(onePersonHost),
    membersUnreadable: hostWith(() => Effect.fail(new StorageError())),
  };
});

export type Organization = Effect.Success<typeof makeOrganization>;

export const withOrganization = <A, E>(body: (organization: Organization) => Effect.Effect<A, E>) =>
  Effect.flatMap(makeOrganization, body).pipe(
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );

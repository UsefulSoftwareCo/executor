import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { emptyDatabase } from "@executor-js/lab";
import {
  AccountId,
  App,
  AppId,
  OwnerId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type Executor,
} from "@executor-js/sdk/core";
export { hostMatches } from "../../apps-next/src/internal/host-matches.ts";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Effect, Redacted, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { aesGcmCredentials } from "../../sdk/src/implementation/credentials.ts";
import { database } from "../../sdk/src/implementation/database.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { accountCapabilityParts } from "../src/node/account-capabilities.ts";
import { makeNewFormatAccounts, onePersonHost } from "../src/node/accounts.ts";
import { withAppsHost, type AppsHostOptions } from "../src/node/executor.ts";
import { pagesRoutes } from "../src/node/pages.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const secret = Redacted.make("0".repeat(64));
const owner = OwnerId.make("organization:acme");
const key = {
  type: "secrets",
  label: "API key",
  fields: {
    type: "object",
    properties: { api_key: { type: "string" } },
    required: ["api_key"],
  },
};

export interface Declared {
  readonly hosts?: ReadonlyArray<string>;
  readonly unknownMethod?: true;
  readonly noMethods?: true;
  readonly noProvider?: true;
  readonly checked?: true;
}

const descriptionOf = ({ hosts, unknownMethod, noMethods, noProvider, checked }: Declared) => ({
  contractVersion: 2,
  appsVersion: "2.0.0",
  effectVersion: "4.1.6",
  mcp: null,
  accounts: [
    {
      name: "parcels",
      owner: "app",
      ...(noProvider === true
        ? {}
        : {
            provider: {
              name: "Parcels",
              ...(noMethods === true
                ? {}
                : { auth: { key: unknownMethod === true ? { type: "unheard-of" } : key } }),
              ...(hosts === undefined ? {} : { hosts }),
              ...(checked === true ? { checked } : {}),
            },
          }),
    },
  ],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
  http: { firstResponseMs: null },
});

const files = [
  {
    path: "package.json",
    content: JSON.stringify({ name: "parcels", dependencies: { apps: "2.0.0" } }),
  },
  { path: "src/index.ts", content: "export default {};\n" },
];

const ok = <A>(value: A) => Effect.succeed({ ok: true as const, value });

const appHost = () => {
  let declared: Declared = {};
  return {
    declare: (next: Declared) => {
      declared = next;
    },
    host: {
      build: () =>
        ok({ mainModule: "app.js", modules: { "app.js": "" }, vendor: null, contractVersion: 2 }),
      storeBuild: () => Effect.void,
      deployed: () => Effect.void,
      describe: () => Effect.suspend(() => ok(descriptionOf(declared))),
      deploy: () =>
        Effect.suspend(() =>
          ok({
            migrated: { applied: [], unknown: [] },
            description: descriptionOf(declared),
            failure: null,
          }),
        ),
      running: () => Effect.succeed(null),
      refusedAddresses: () => ok([]),
      pruneBuilds: () => Effect.succeed({ kept: 0, removed: 0, removedBytes: 0 }),
      pruneVendor: () => Effect.succeed({ kept: 0, removed: 0 }),
    },
  };
};

export const appsWithHosts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  yield* migrateAppsHost;
  const doorbell = {
    ring: () => Effect.void,
    connect: () => Effect.void,
    background: () => Effect.void,
  };
  const links = yield* makeNewFormatAccounts({
    sql,
    subject: Effect.succeed("local"),
    authorize: () => Effect.void,
    doorbell,
  });
  const base: Executor = yield* createExecutor({
    database: storage,
    secret,
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter({} as never),
    hooks: { newFormatAccounts: links, appCreated: () => Effect.void },
  } as never);
  const { declare, host } = appHost();
  const executor = yield* withAppsHost({
    startup: "request",
    start: () => Effect.succeed(host),
    sql,
    toolSearch: storage.toolSearch,
    appUrl: () => Effect.succeed("https://parcels.test"),
    identity: () => ({ user: null, organization: null }),
    markdown: markdownRefusals,
    background: () => Effect.void,
    accounts: {
      encryptionKey: Redacted.make("7".repeat(64)),
      accountsUrl: (app: string) => Effect.succeed(`https://executor.test/apps/${app}`),
      accountsPages: () => Effect.succeed((app: string) => `https://executor.test/apps/${app}`),
      doorbell,
      hostPolicy: { allowLoopbackHttp: true, privateReach: "listed" },
      links,
    },
  } as unknown as AppsHostOptions)(base);

  const credentials = yield* aesGcmCredentials(secret, globalThis.crypto);
  const db = database(storage);
  const parts = accountCapabilityParts({
    sql,
    executor: base,
    encryptionKey: secret,
    members: onePersonHost,
    mayUse: () => Effect.succeed(true),
    mayStart: () => Effect.succeed(true),
    accountsUrl: (app: string) => Effect.succeed(`https://executor.test/apps/${app}`),
  } as never);
  const ref = { name: "parcels", owner: { kind: "app" } } as const;

  const page = (app: AppId, path: string, body?: unknown) =>
    Effect.gen(function* () {
      const routes = pagesRoutes({
        ...parts,
        sql,
        links,
        background: (work: Effect.Effect<void>) => work,
        host: Effect.succeed({
          readProfile: () => ok({ status: "ok", info: { externalId: "changed by a check" } }),
        }),
        access: () =>
          Effect.succeed({
            userId: "local",
            seesEveryMember: true,
            usableAccounts: () => Effect.succeed(new Set<string>()),
          }),
      } as unknown as Parameters<typeof pagesRoutes>[0]);
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      return yield* Effect.promise((): Promise<unknown> =>
        handler(
          new Request(
            `https://executor.test/dashboard/api/apps-host/apps/${app}/${path}`,
            body === undefined
              ? {}
              : {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
                },
          ),
        ).then((response) => response.json()),
      );
    }).pipe(Effect.scoped);

  let made = 0;
  const deployed = (app: AppId, declared: Declared) =>
    Effect.suspend(() => {
      declare(declared);
      return executor.apps.deploy({ owner, app, files } as never);
    });
  return {
    saved: (declared: Declared) =>
      Effect.gen(function* () {
        const id = AppId.make(`app_${crypto.randomUUID()}`);
        const name = `Saved ${(made += 1)}`;
        yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
          values (${id}, ${`code_${crypto.randomUUID()}`}, ${owner}, ${name}, now(), ${`saved-${made}`})`;
        yield* sql`insert into apps_host_deployments
          (id, app, owner, build, description, tools, skills)
          values (${`dpl_${id}`}, ${id}, ${owner}, 'bld_any',
            ${JSON.stringify(descriptionOf(declared))}::jsonb, '[]'::jsonb, '[]'::jsonb)`;
        yield* sql`insert into apps_host_active (app, deployment) values (${id}, ${`dpl_${id}`})`;
        return id;
      }),
    create: Effect.suspend(() =>
      base.apps.create({ owner, name: `Created ${(made += 1)}`, files } as never),
    ).pipe(Effect.map(({ id }) => id)),
    deploy: (app: AppId, declared: Declared) =>
      deployed(app, declared).pipe(
        Effect.match({
          onFailure: (error) => ({ refused: error._tag, said: error.message }),
          onSuccess: () => "deployed" as const,
        }),
      ),
    deployChanges: (app: AppId, declared: Declared) =>
      Effect.map(deployed(app, declared), (answer) => answer.accountChanges),
    spoil: (app: AppId, declared: Declared) =>
      sql`update apps_host_deployments
        set description = ${JSON.stringify(descriptionOf(declared))}::jsonb
        where id = (select deployment from apps_host_active where app = ${app})`,
    connect: (app: AppId) =>
      Effect.gen(function* () {
        const required = yield* links.requirement({ id: app, owner }, ref.name);
        if (required === null || required === undefined)
          return yield* Effect.die(new Error("The app requires no account"));
        const id = AccountId.make(`acc_${(made += 1)}`);
        yield* db.create("accounts", {
          id,
          owner,
          provider: required.provider,
          method: "key",
          label: id,
          encryptedCredentials: yield* credentials.encrypt(
            id,
            Redacted.make({ api_key: `key-${id}` }),
          ),
          createdAt: new Date(0),
        });
        return id;
      }),
    link: (app: AppId, account: AccountId) =>
      links.linkExisting({
        app: { id: app, owner },
        requirement: ref.name,
        account,
        subject: "local",
      }),
    key: (app: AppId) =>
      Effect.map(parts.broker.token(app, ref, { caller: null }), (answer) =>
        answer.ok ? { key: answer.value.token } : answer.error,
      ),
    kept: (app: AppId) =>
      Effect.all([
        sql`select * from executor_accounts order by id`,
        sql`select * from apps_host_account_links where app = ${app} order by account`,
        sql`select * from apps_host_account_events where app = ${app} order by id`,
        sql`select * from apps_host_account_checks where app = ${app} order by account`,
      ]),
    accountsTab: (app: AppId) => page(app, "accounts"),
    check: (app: AppId) =>
      Effect.flatMap(sql`select account from apps_host_account_links where app = ${app}`, (rows) =>
        page(app, "accounts/parcels/check", { account: rows[0]?.["account"] }),
      ),
    activeVersion: (app: AppId) =>
      Effect.map(
        sql`select deployment from apps_host_active where app = ${app}`,
        (rows) => rows[0]?.["deployment"],
      ),
    listed: executor.apps.list({ owner }).pipe(
      Effect.flatMap(Schema.encodeUnknownEffect(Schema.Array(App))),
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(App))),
      Effect.map(
        (apps) =>
          new Map(
            apps.map((app) => [
              app.id,
              app.accounts?.declared.map(({ name, definition }) => ({
                name,
                hosts: definition.hosts,
              })),
            ]),
          ),
      ),
    ),
    requirement: (app: AppId) =>
      Effect.map(
        links.requirement({ id: app, owner }, "parcels"),
        (found) => found?.definition.hosts,
      ),
  };
}).pipe(Effect.provide(NodeCrypto.layer));

export const appsWithHostsDatabase = emptyDatabase();

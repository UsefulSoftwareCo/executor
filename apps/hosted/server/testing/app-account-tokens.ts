import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { emptyDatabase } from "@executor-js/lab";
import { Clock, Effect, Redacted } from "effect";
import { HttpClient, HttpClientResponse, HttpRouter } from "effect/http";
import { SqlClient, Statement } from "effect/sql";
import {
  AccountId,
  AppId,
  OwnerId,
  makeExecutorStorage,
  type Executor,
  type ResourceLifecycle,
} from "@executor-js/sdk/core";
import { defaultUrlPolicy } from "@executor-js/utils/url-policy";
import {
  accountCapabilitiesAnswer,
  accountCapabilityParts,
} from "../../../../packages/apps-host/src/node/account-capabilities.ts";
import { beginUnlink } from "../../../../packages/apps-host/src/node/account-events.ts";
import {
  makeNewFormatAccounts,
  onePersonHost,
} from "../../../../packages/apps-host/src/node/accounts.ts";
import { pagesRoutes } from "../../../../packages/apps-host/src/node/pages.ts";
import { migrateAppsHost } from "../../../../packages/apps-host/src/node/storage-migrations.ts";
import { createExecutor } from "../../../../packages/sdk/src/implementation/create.ts";
import { aesGcmCredentials } from "../../../../packages/sdk/src/implementation/credentials.ts";
import { database } from "../../../../packages/sdk/src/implementation/database.ts";
import { markdownRefusals } from "../../../../packages/sdk/src/implementation/markdown.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../../../../packages/sdk/src/implementation/runtime.ts";
import { memoryRepositories } from "../../../../packages/sdk/src/testing.ts";
import { hostedAppsHostAccountRules } from "../src/apps-host-accounts.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";

export const departed = "user_departed";
const secret = Redacted.make("7".repeat(64));
const dashboard = "https://dashboard.test";
const vendor = "https://vendor.test";
const hosts = {
  hosted: {
    owner: "organization:org_here",
    elsewhere: "organization:org_elsewhere",
    person: "user_ada",
    page: (app: string) => `${dashboard}/org/here/apps/${app}`,
  },
  local: {
    owner: "local",
    elsewhere: "executor-local",
    person: "local",
    page: (app: string) => `${dashboard}/apps/${app}`,
  },
} as const;

const response = {
  type: "object",
  properties: { access_token: { type: "string" } },
  required: ["access_token"],
};
const keyFields = {
  type: "object",
  properties: { api_key: { type: "string" } },
  required: ["api_key"],
};
const providerNamed = (name: string) => ({
  name,
  auth: {
    key: { type: "secrets", label: "API key", fields: keyFields },
    oauth: { type: "oauth2", discover: vendor, response },
  },
});

export interface Ref {
  readonly name: string;
  readonly owner: { readonly kind: "app" } | { readonly kind: "user"; readonly userId: string };
  readonly accountId?: string;
}
export interface Asked {
  readonly use?: Readonly<Record<string, unknown>>;
  readonly server?: 0 | 1;
  readonly before?: {
    readonly statement: RegExp;
    readonly nth?: number;
    readonly run: Effect.Effect<unknown, unknown>;
  };
}

export const tokenOf = (account: string) => ({ token: `key-${account}` });

const openStorage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  yield* migrateAppsHost;
  yield* sql`create table organization (id text primary key, slug text not null)`;
  yield* sql`create table member ("organizationId" text not null, "userId" text not null)`;
  yield* migrateOrganizationRemovals;
  yield* sql`insert into organization values ('org_here', 'here'), ('org_elsewhere', 'elsewhere')`;
  yield* sql`insert into member values ('org_here', 'user_ada'), ('org_elsewhere', ${departed})`;
  return { sql, storage };
});

const openHost = (name: keyof typeof hosts, { sql, storage }: Effect.Success<typeof openStorage>) =>
  Effect.gen(function* () {
    const { owner, elsewhere, person, page } = hosts[name];
    const db = database(storage);
    const credentials = yield* aesGcmCredentials(secret, globalThis.crypto);
    const rules = hostedAppsHostAccountRules(sql);
    const links = yield* makeNewFormatAccounts({
      sql,
      subject: Effect.succeed(person),
      authorize: () => Effect.void,
      doorbell: {
        ring: () => Effect.void,
        connect: () => Effect.void,
        background: () => Effect.void,
      },
    });

    const refreshes: Array<string | null> = [];
    let duringRefresh: Effect.Effect<unknown, unknown> = Effect.void;
    const tokenEndpoint = HttpClient.make((request) =>
      Effect.gen(function* () {
        const { body } = request;
        const form = yield* Effect.promise(() =>
          new Response("body" in body ? (body.body as BodyInit) : null).text(),
        );
        refreshes.push(new URLSearchParams(form).get("refresh_token"));
        yield* Effect.orDie(duringRefresh);
        const spent = refreshes.length;
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            access_token: `access-${spent}`,
            refresh_token: `refresh-${spent}`,
            token_type: "Bearer",
            expires_in: 3600,
          }),
        );
      }),
    );
    const server = Effect.gen(function* () {
      const executor: Executor = yield* createExecutor({
        database: storage,
        secret,
        git: memoryRepositories(),
        markdown: markdownRefusals,
        blobs: memoryBlobStore(),
        runtime: runtimeAdapter({} as never),
        oauth: { httpClient: tokenEndpoint, clientName: "Executor", urlPolicy: defaultUrlPolicy },
        hooks: { newFormatAccounts: links } as unknown as ResourceLifecycle,
      });
      const options = {
        sql,
        executor,
        encryptionKey: secret,
        ...(name === "hosted"
          ? {
              members: rules.members,
              mayUse: rules.mayUse,
              mayStart: rules.mayStart,
              accountsUrl: rules.appPage(dashboard),
            }
          : {
              members: onePersonHost,
              mayUse: () => Effect.succeed(true),
              mayStart: () => Effect.succeed(true),
              accountsUrl: (app: string) => Effect.succeed(page(app)),
            }),
      };
      return { executor, options, answer: accountCapabilitiesAnswer(options) };
    });
    const servers = [yield* server, yield* server] as const;
    const post = (path: string, body: unknown, asked = 0) =>
      servers[asked === 0 ? 0 : 1]
        .answer(
          new Request(`http://control.internal/apps/${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        )
        .pipe(Effect.flatMap((answered) => Effect.promise(() => answered!.json())));

    const accountsPage = (app: string) =>
      Effect.gen(function* () {
        const { broker, settings, events } = accountCapabilityParts(servers[0].options);
        const routes = pagesRoutes({
          sql,
          broker,
          settings,
          events,
          links,
          background: () => Effect.void,
          access: () =>
            Effect.succeed({
              userId: person,
              seesEveryMember: true,
              usableAccounts: () => Effect.succeed(new Set<string>()),
            }),
        } as unknown as Parameters<typeof pagesRoutes>[0]);
        const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        return yield* Effect.promise((): Promise<unknown> =>
          handler(new Request(`${dashboard}/dashboard/api/apps-host/apps/${app}/accounts`)).then(
            (response) => response.json(),
          ),
        );
      }).pipe(Effect.scoped);

    let made = 0;
    const deploy = (
      accounts: ReadonlyArray<{ name: string; owner: string; many?: true; service?: string }>,
    ) =>
      Effect.gen(function* () {
        const app = AppId.make(`app_${name}_${(made += 1)}`);
        yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
          values (${app}, ${`code_${app}`}, ${owner}, ${app}, now(), ${app.replaceAll("_", "-")})`;
        const description = {
          accounts: accounts.map(({ service = "Ledger", ...account }) => ({
            ...account,
            provider: providerNamed(service),
          })),
        };
        yield* sql`insert into apps_host_deployments
          (id, app, owner, build, description, tools, skills)
          values (${`dpl_${app}`}, ${app}, ${owner}, 'bld_any', ${JSON.stringify(description)}::jsonb,
            '[]'::jsonb, '[]'::jsonb)`;
        yield* sql`insert into apps_host_active (app, deployment) values (${app}, ${`dpl_${app}`})`;
        return app;
      });
    const declaring = yield* deploy([{ name: "mine", owner: "user" }]);
    const required = yield* links.requirement(
      { id: declaring, owner: OwnerId.make(owner) },
      "mine",
    );
    if (required === null || required === undefined)
      return yield* Effect.die(new Error("The app requires no account"));
    const ledger = required.provider;

    const connect = (
      options: { readonly from?: "elsewhere"; readonly signIn?: "expired" | "fresh" } = {},
    ) =>
      Effect.gen(function* () {
        const id = AccountId.make(`acc_${name}_${(made += 1)}`);
        const { signIn } = options;
        const fields =
          signIn === undefined ? { api_key: `key-${id}` } : { access_token: "access-0" };
        yield* db.create("accounts", {
          id,
          owner: OwnerId.make(options.from === undefined ? owner : elsewhere),
          provider: ledger,
          method: signIn === undefined ? "key" : "oauth",
          label: id,
          encryptedCredentials: yield* credentials.encrypt(id, Redacted.make(fields)),
          createdAt: new Date(0),
        });
        if (signIn === undefined) return id;
        const grant = {
          server: {
            issuer: vendor,
            authorization_endpoint: `${vendor}/authorize`,
            token_endpoint: `${vendor}/token`,
          },
          client: { client_id: "client", token_endpoint_auth_method: "none" },
          refreshToken: "refresh-0",
          response,
          ...(signIn === "expired" ? { expiresAt: 1 } : {}),
          fields,
        };
        yield* db.create("oauthGrants", {
          id,
          encrypted: yield* credentials.encrypt(id, Redacted.make(grant)),
          status: "ready_connected",
          updatedAt: new Date(),
        });
        return id;
      });
    const link = (app: string, ref: Ref, account: string, by: string = person) =>
      sql`insert into apps_host_account_links
        (app, name, owner_kind, user_id, account, linked_by, label)
        values (${app}, ${ref.name}, ${ref.owner.kind},
          ${ref.owner.kind === "user" ? ref.owner.userId : null}, ${account},
          ${ref.owner.kind === "user" ? ref.owner.userId : by}, ${account})`;

    const ask = (app: string, account: Ref, asked: Asked = {}) =>
      Effect.suspend(() => {
        const sent: Array<string> = [];
        const { before } = asked;
        let matched = 0;
        const use = { caller: person, hostCaller: person, ...asked.use };
        return post(`${app}/accounts/token`, { account, use }, asked.server).pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) =>
            Effect.gen(function* () {
              const text = statement.compile()[0].toLowerCase().replace(/\s+/gu, " ");
              if (before?.statement.test(text) === true && (matched += 1) === (before.nth ?? 1))
                yield* before.run.pipe(
                  Effect.provideService(Statement.CurrentTransformer, undefined),
                  Effect.orDie,
                );
              sent.push(text);
              return statement;
            }),
          ),
          Effect.map(
            (body: { readonly ok: boolean; value?: { token: string }; error?: unknown }) => ({
              answer: body.ok ? { token: body.value?.token } : body.error,
              sent,
            }),
          ),
        );
      });

    return {
      name,
      sql,
      person,
      page,
      executor: servers[0].executor,
      owner: OwnerId.make(owner),
      refreshes,
      whileRefreshing: (work: Effect.Effect<unknown, unknown>) => {
        duringRefresh = work;
      },
      deploy,
      connect,
      link,
      unlink: (app: string, { name: slot, owner: holder }: Ref, account: string) =>
        beginUnlink(sql, { app, name: slot, owner: holder, account, cause: "unlink" }),
      startHook: (app: string, id: string) => post(`${app}/events/start`, { id }),
      ask,
      accountsPage,
      usesOf: (app: string) =>
        Effect.map(
          sql`select coalesce(sum(uses), 0)::int as uses from apps_host_account_uses
            where app = ${app}`,
          (rows) => rows[0]?.["uses"],
        ),
    };
  });

export type TokenHost = Effect.Success<ReturnType<typeof openHost>>;

export const onEachHost = <E>(body: (host: TokenHost) => Effect.Effect<unknown, E>) =>
  Effect.gen(function* () {
    const opened = yield* openStorage;
    for (const name of ["hosted", "local"] as const) yield* body(yield* openHost(name, opened));
  }).pipe(
    Effect.provide([emptyDatabase(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest]),
    Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
  );

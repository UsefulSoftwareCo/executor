import {
  appsHostMembers,
  appsHostPages,
  makeDoorbell,
  makeNewFormatAccounts,
  type AppsHostOptions,
} from "@executor-js/apps-host/portable";
import {
  hostedAppsHostAccountRules,
  hostedAppsHostPagesAccess,
} from "@executor-js/hosted-server/apps-host-accounts";
import { SessionAuthentication } from "@executor-js/hosted-server/auth";
import { HostedExecutor } from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  accountConnectValid,
  derivedAccountConnectKey,
  signAccountConnect,
  withAccountConnectToken,
} from "@executor-js/apps-host/connect-return";
import { OwnerId, type Executor } from "@executor-js/sdk/core";
import { Context, Effect, Layer, Redacted, Schema, Scope } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import type { NewFormatAccountsFor } from "./cloud-executor-accounts.ts";
import type { SqlClient } from "effect/sql";

export interface CloudAppsAccountsInput {
  readonly sql: SqlClient.SqlClient;
  readonly dashboardOrigin: string;
  readonly settingsKey: Redacted.Redacted<string>;
  readonly background: (work: Effect.Effect<void>) => void;
  readonly recheckAfterForTestMs?: number | undefined;
  readonly owners: ReadonlyArray<string> | undefined;
}

export const recheckAfterForTest = (value: unknown) =>
  typeof value === "string" && /^[1-9][0-9]*$/u.test(value) ? Number(value) : undefined;

export const cloudAppsAccounts = (input: CloudAppsAccountsInput) =>
  Effect.gen(function* () {
    const rules = hostedAppsHostAccountRules(input.sql);
    const doorbell = makeDoorbell(input.background);
    const links = yield* makeNewFormatAccounts({
      sql: input.sql,
      doorbell,
      subject: rules.subject,
      authorize: rules.authorizeLink,
    });
    const returnKey = yield* derivedAccountConnectKey(
      globalThis.crypto,
      Redacted.value(input.settingsKey),
    ).pipe(Effect.orDie);
    const options = (executor: Executor): NonNullable<AppsHostOptions["accounts"]> => ({
      encryptionKey: input.settingsKey,
      accountsUrl: rules.appPage(input.dashboardOrigin),
      accountsPages: rules.appPages(input.dashboardOrigin),
      doorbell,
      hostPolicy: { allowLoopbackHttp: false },
      ...(input.recheckAfterForTestMs === undefined
        ? {}
        : { recheckAfterForTestMs: input.recheckAfterForTestMs }),
      startConnection: (start) =>
        rules
          .startConnection(
            Effect.succeed(executor),
            input.dashboardOrigin,
          )(start)
          .pipe(
            Effect.flatMap((started) =>
              signAccountConnect(globalThis.crypto, returnKey, started.connection).pipe(
                Effect.orDie,
                Effect.map((token) => ({
                  ...started,
                  url: withAccountConnectToken(started.url, token),
                })),
              ),
            ),
          ),
      mayManage: rules.mayManage,
      members: rules.members,
      mayUse: rules.mayUse,
      departedLinks: rules.departedLinks,
      owners: input.owners,
      connectionToken: (connection, token) =>
        accountConnectValid(globalThis.crypto, returnKey, connection, token),
      links,
    });
    const pages = (executor: Executor, session: SessionAuthentication["Service"]) =>
      appsHostPages(executor, hostedAppsHostPagesAccess(input.sql, session));
    const memberDeparted = (executor: Executor) => (organization: string, member: string) => {
      const members = appsHostMembers(executor);
      return members === undefined
        ? Effect.void
        : members
            .endLinks({ owner: OwnerId.make(`organization:${organization}`), member })
            .pipe(Effect.asVoid);
    };
    return { newFormatAccounts: links, options, pages, memberDeparted };
  });

const dashboardPrefix = "/dashboard/api/apps-host/";

export const cloudAppsHostDashboard: Effect.Effect<
  HttpServerResponse.HttpServerResponse | undefined,
  never,
  | HttpServerRequest.HttpServerRequest
  | Scope.Scope
  | SessionAuthentication
  | GroupDatabase
  | HostedExecutor
> = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!new URL(request.url, "http://dashboard.internal").pathname.startsWith(dashboardPrefix))
    return undefined;
  const executor = yield* Effect.flatten(HostedExecutor);
  const sql = yield* Effect.flatten(GroupDatabase);
  const session = yield* SessionAuthentication;
  const handler = yield* HttpRouter.toHttpEffect(
    appsHostPages(executor, hostedAppsHostPagesAccess(sql, session)),
  ).pipe(Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap));
  return yield* handler;
}).pipe(
  Effect.catch(() =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          _tag: "Unavailable",
          message: "Executor could not answer this app's accounts or settings.",
        },
        { status: 503 },
      ),
    ),
  ),
);

export const cloudAppsHostDashboardRoute = Layer.unwrap(
  Effect.gen(function* () {
    const built = Context.pick(
      SessionAuthentication,
      GroupDatabase,
      HostedExecutor,
    )(yield* Effect.context<SessionAuthentication | GroupDatabase | HostedExecutor>());
    return HttpRouter.add(
      "*",
      "/dashboard/api/apps-host/*",
      cloudAppsHostDashboard.pipe(
        Effect.updateContext(
          (request: Context.Context<HttpServerRequest.HttpServerRequest | Scope.Scope>) =>
            Context.merge(request, built),
        ),
        Effect.map((response) => response ?? HttpServerResponse.empty({ status: 404 })),
      ),
    );
  }),
);

const SettingsKey = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const cloudSettingsKey = (value: unknown) =>
  Schema.decodeUnknownEffect(SettingsKey)(value).pipe(Effect.orDie, Effect.map(Redacted.make));

export type CloudAppsAccounts = Effect.Success<ReturnType<typeof cloudAppsAccounts>>;

export const cloudAccountsPerExecution = (input: {
  readonly dashboardOrigin: string;
  readonly settingsKey: Redacted.Redacted<string>;
  readonly recheckAfterForTestMs?: number | undefined;
  readonly owners: ReadonlyArray<string> | undefined;
}) => {
  const accountsOf = new WeakMap<SqlClient.SqlClient, CloudAppsAccounts>();
  const accountsFor: NewFormatAccountsFor = (sql, background) =>
    cloudAppsAccounts({
      sql,
      dashboardOrigin: input.dashboardOrigin,
      settingsKey: input.settingsKey,
      background,
      recheckAfterForTestMs: input.recheckAfterForTestMs,
      owners: input.owners,
    }).pipe(
      Effect.tap((made) => Effect.sync(() => accountsOf.set(sql, made))),
      Effect.map((made) => made.newFormatAccounts),
      Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
      Effect.orDie,
    );
  const accountsIn = (sql: SqlClient.SqlClient) => {
    const made = accountsOf.get(sql);
    return made === undefined
      ? Effect.die(new Error("This execution's executor was built without new-format accounts"))
      : Effect.succeed(made);
  };
  return { accountsFor, accountsIn };
};

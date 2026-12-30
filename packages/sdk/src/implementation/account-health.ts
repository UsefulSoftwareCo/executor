import { Clock, Context, Effect, Match, Option, Redacted, Result, Schema } from "effect";
import type { HostApi } from "../contracts/executor.ts";
import { versionHostApi } from "./declarations.ts";
import {
  AccountInfo,
  HostOperationFailed,
  ProviderError,
  type HostAccount,
  type HostAccounts,
} from "apps/contracts";
import { AccountCheckStatus, type AccountHealth } from "../contracts/account.ts";
import type { AccountScope, App } from "../contracts/apps.ts";
import type { Executor } from "../contracts/executor.ts";
import { OAuthReconnectRequired, OAuthRenewalFailed } from "../contracts/oauth.ts";
import type { Runtime } from "../contracts/runtime.ts";
import {
  AccountId,
  JsonObject,
  StorageError,
  type AppId,
  type OwnerId,
} from "../contracts/shared.ts";
import { AppNotFound } from "../contracts/apps.ts";
import { type AccountCredential, invocationAccount, validateFields } from "./provider.ts";
import { StoredVersion, type StoredAccount } from "../contracts/storage.ts";
import { storedAccount } from "./accounts.ts";
import { inOrder, query, type Query } from "./database.ts";
import type { makeOAuth } from "./oauth.ts";
import type { FirstPartyOAuthClient } from "../contracts/oauth.ts";

const checkedAccounts = (scope: AccountScope, slot: string, account: HostAccount): HostAccounts =>
  scope === "app" ? { app: { [slot]: account } } : { app: {}, user: { [slot]: account } };

const checkMillis = 15_000;
const reportMillis = 1_000;

type OAuth = Pick<ReturnType<typeof makeOAuth>, "resolve" | "renewRejected">;
type ListApps = (input: {
  readonly owner?: OwnerId;
  readonly ids?: readonly AppId[];
}) => Effect.Effect<readonly App[], StorageError>;
type HealthAccount = Pick<StoredAccount, "id" | "provider" | "credentialGeneration">;
export interface AccountHealthReadAhead {
  readonly apps?: readonly App[];
}
export const AccountHealthReadAhead = Context.Reference<AccountHealthReadAhead | undefined>(
  "executor/AccountHealthReadAhead",
  { defaultValue: () => undefined },
);
type CheckRow = {
  readonly account: string;
  readonly app: string;
  readonly deployment: string;
  readonly credentialGeneration: number;
  readonly status: string;
  readonly checkedAt: Date;
  readonly info: unknown;
  readonly infoCheckedAt: Date | null;
  readonly message: string | null;
};

const checkedSlot = (app: App, account: Pick<HealthAccount, "provider">) =>
  Object.entries(app.requirements.accounts)
    .filter(([, required]) => required.provider === account.provider && required.health === true)
    .map(([slot, required]) => ({ slot, required }))
    .sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0))[0];

const sameFields = Schema.toEquivalence(JsonObject);
const unsavedAccount = AccountId.make("acc_unsaved");
const decodeFields = (fields: Redacted.Redacted<unknown>) =>
  Schema.decodeUnknownEffect(JsonObject)(Redacted.value(fields)).pipe(
    Effect.mapError(() => new StorageError()),
  );

const statusOf = (error: unknown): AccountCheckStatus =>
  Schema.is(OAuthReconnectRequired)(error)
    ? "credentials_rejected"
    : Schema.is(OAuthRenewalFailed)(error)
      ? "upstream_unavailable"
      : Schema.is(ProviderError)(error)
        ? Match.value(error.reason).pipe(
            Match.when("unauthorized", () => "credentials_rejected" as const),
            Match.when("forbidden", () => "forbidden" as const),
            Match.when("unavailable", () => "upstream_unavailable" as const),
            Match.when("rate_limited", () => "upstream_unavailable" as const),
            Match.when("rejected", () => "check_failed" as const),
            Match.exhaustive,
          )
        : "check_failed";

const messageOf = (error: unknown, late: boolean): string | undefined => {
  if (Schema.is(HostOperationFailed)(error) && error.message !== undefined && error.message !== "")
    return error.message;
  if (Schema.is(ProviderError)(error) && error.reason === "rejected") {
    const stated =
      error.upstream === undefined
        ? ""
        : `: ${error.upstream.code}${error.upstream.message === undefined ? "" : ` (${error.upstream.message})`}`;
    return `${error.status === undefined ? "The service refused the check" : `The service answered HTTP ${error.status}`}${stated}.`;
  }
  return late ? `The check did not finish within ${checkMillis / 1_000} seconds.` : undefined;
};

export const makeAccountHealth = (
  db: Query,
  runtime: Runtime,
  oauth: OAuth,
  clients: ReadonlyMap<string, FirstPartyOAuthClient>,
  listApps: ListApps,
  hostApi: HostApi | undefined,
) => {
  const project = (account: HealthAccount, apps: readonly App[], rows: readonly CheckRow[]) =>
    Effect.gen(function* () {
      const latest = rows
        .filter((row) => row.info !== null && row.infoCheckedAt !== null)
        .sort((a, b) => (b.infoCheckedAt?.getTime() ?? 0) - (a.infoCheckedAt?.getTime() ?? 0))[0];
      const info =
        latest === undefined ? Option.none() : Schema.decodeUnknownOption(AccountInfo)(latest.info);
      return {
        account: account.id,
        info: Option.getOrNull(info),
        infoCheckedAt: Option.isSome(info) ? (latest?.infoCheckedAt ?? null) : null,
        apps: yield* Effect.forEach(apps, (app) =>
          Effect.gen(function* () {
            const row = rows.find((item) => item.app === app.id);
            const check =
              row === undefined
                ? null
                : {
                    status: yield* Schema.decodeUnknownEffect(AccountCheckStatus)(row.status).pipe(
                      Effect.mapError(() => new StorageError()),
                    ),
                    checkedAt: row.checkedAt,
                    current:
                      row.deployment === app.activeVersion &&
                      row.credentialGeneration === account.credentialGeneration,
                    ...(row.message === null ? {} : { message: row.message }),
                  };
            return { app: app.id, checkable: checkedSlot(app, account) !== undefined, check };
          }),
        ),
      } satisfies AccountHealth;
    });

  const readApps = (ids: readonly AppId[]) =>
    Effect.gen(function* () {
      if (ids.length === 0) return [] as readonly App[];
      const ahead = yield* AccountHealthReadAhead;
      const known = ahead?.apps;
      if (known === undefined) return yield* listApps({ ids });
      const byId = new Map(known.map((app) => [app.id, app]));
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length > 0)
        for (const app of yield* listApps({ ids: missing })) byId.set(app.id, app);
      return ids.flatMap((id) => {
        const app = byId.get(id);
        return app === undefined ? [] : [app];
      });
    });

  const report = <E>(
    account: Effect.Effect<HealthAccount, E>,
    id: AccountId,
    ids: readonly AppId[],
  ) =>
    Effect.gen(function* () {
      const [stored, [apps, rows]] = yield* inOrder(
        account,
        inOrder(
          readApps(ids),
          query(() => db.findMany("accountChecks", { where: (b) => b("account", "=", id) })),
        ),
      );
      return yield* project(stored, apps, rows);
    });

  const listHealth = (input: Parameters<Executor["accounts"]["listHealth"]>[0]) =>
    Effect.gen(function* () {
      const accounts = yield* query(() =>
        db.findMany("accounts", {
          select: ["id", "provider", "credentialGeneration"],
          where: (b) => (input.owner === undefined ? true : b("owner", "=", input.owner)),
          orderBy: ["id", "asc"],
        }),
      );
      if (accounts.length === 0) return [];
      const ids = accounts.map((account) => account.id);
      const linked = [...new Set(input.links.map((link) => link.app))];
      const [rows, apps] = yield* inOrder(
        query(() => db.findMany("accountChecks", { where: (b) => b("account", "in", ids) })),
        readApps(linked),
      );
      return yield* Effect.forEach(accounts, (account) =>
        project(
          account,
          apps.filter((app) =>
            input.links.some((link) => link.app === app.id && link.account === account.id),
          ),
          rows.filter((row) => row.account === account.id),
        ),
      );
    }).pipe(Effect.withSpan("sdk.accounts.listHealth"));

  const checkApp = (app: App, account: StoredAccount) =>
    Effect.gen(function* () {
      const target = checkedSlot(app, account);
      if (target === undefined || app.activeVersion === null) return;
      const versionId = app.activeVersion;
      const row = yield* query(() =>
        db.findFirst("deployments", { where: (b) => b("id", "=", versionId) }),
      );
      if (row === null) return;
      const version = yield* Schema.decodeUnknownEffect(StoredVersion)(row).pipe(
        Effect.mapError(() => new StorageError()),
      );
      const startedAt = yield* Clock.currentTimeMillis;
      const deadline = startedAt + checkMillis - reportMillis;
      const definition = target.required.definition;
      const attempt = (credential: AccountCredential) =>
        runtime.checkAccount({
          app: app.id,
          build: version.build,
          hostApi: versionHostApi(hostApi, version),
          requirement: target.slot,
          deadline,
          accounts: Redacted.make(
            checkedAccounts(
              target.required.scope,
              target.slot,
              invocationAccount(account, definition, credential, clients),
            ),
          ),
        });
      const outcome = yield* Effect.gen(function* () {
        const credential = yield* oauth.resolve(account, definition);
        const first = yield* attempt(credential).pipe(Effect.result);
        if (Result.isSuccess(first)) return first.success;
        const refused = first.failure;
        if (!Schema.is(ProviderError)(refused) || refused.reason !== "unauthorized")
          return yield* Effect.fail(refused);
        const fields = Redacted.value(credential.fields);
        const renewed = yield* oauth.renewRejected({ kind: "check" }, account, definition, fields);
        if (sameFields(Redacted.value(renewed.fields), fields)) return yield* Effect.fail(refused);
        return yield* attempt(renewed);
      }).pipe(Effect.timeout(checkMillis), Effect.result);
      const late = (yield* Clock.currentTimeMillis) >= deadline;
      if (Result.isFailure(outcome) && Schema.is(StorageError)(outcome.failure))
        return yield* Effect.fail(outcome.failure);
      const status = Result.isSuccess(outcome) ? "healthy" : statusOf(outcome.failure);
      const reported = Result.isSuccess(outcome) ? outcome.success.accountInfo : undefined;
      const info =
        reported === undefined
          ? undefined
          : yield* Schema.encodeEffect(AccountInfo)(reported).pipe(
              Effect.mapError(() => new StorageError()),
            );
      const checkedAt = new Date(startedAt);
      const state = {
        deployment: version.id,
        credentialGeneration: account.credentialGeneration,
        status,
        checkedAt,
        message: Result.isSuccess(outcome) ? null : (messageOf(outcome.failure, late) ?? null),
        ...(info === undefined ? {} : { info, infoCheckedAt: checkedAt }),
      };
      const existing = yield* query(() =>
        db.findFirst("accountChecks", {
          where: (b) => b.and(b("account", "=", account.id), b("app", "=", app.id)),
        }),
      );
      if (existing !== null && existing.checkedAt.getTime() > startedAt) return;
      const id = `${account.id}:${app.id}`;
      yield* query(() =>
        db.upsert("accountChecks", {
          where: (b) => b("id", "=", id),
          create: { id, account: account.id, app: app.id, ...state },
          update: state,
        }),
      );
      yield* Effect.annotateCurrentSpan({
        "executor.account.check.status": status,
      });
    }).pipe(
      Effect.withSpan("sdk.accounts.checkApp", {
        attributes: { "executor.app.id": app.id, "executor.account.id": account.id },
      }),
    );

  const checkCredentials = (input: Parameters<Executor["apps"]["checkCredentials"]>[0]) =>
    Effect.gen(function* () {
      const [app] = yield* listApps({
        ids: [input.app],
        ...(input.owner === undefined ? {} : { owner: input.owner }),
      });
      if (app === undefined) return yield* new AppNotFound({ app: input.app });
      const target = checkedSlot(app, { provider: input.provider });
      const versionId = app.activeVersion;
      if (target === undefined || versionId === null) return null;
      const fields = yield* validateFields(
        input.provider,
        target.required.definition,
        input.method,
        input.fields,
      ).pipe(Effect.flatMap(decodeFields));
      const row = yield* query(() =>
        db.findFirst("deployments", { where: (b) => b("id", "=", versionId) }),
      );
      if (row === null) return null;
      const version = yield* Schema.decodeUnknownEffect(StoredVersion)(row).pipe(
        Effect.mapError(() => new StorageError()),
      );
      const deadline = (yield* Clock.currentTimeMillis) + checkMillis - reportMillis;
      const outcome = yield* runtime
        .checkAccount({
          app: app.id,
          build: version.build,
          hostApi: versionHostApi(hostApi, version),
          requirement: target.slot,
          deadline,
          accounts: Redacted.make(
            checkedAccounts(target.required.scope, target.slot, {
              id: unsavedAccount,
              provider: target.required.definition,
              method: input.method,
              generation: 0,
              fields,
            }),
          ),
        })
        .pipe(Effect.timeout(checkMillis), Effect.result);
      const late = (yield* Clock.currentTimeMillis) >= deadline;
      if (Result.isFailure(outcome) && Schema.is(StorageError)(outcome.failure))
        return yield* Effect.fail(outcome.failure);
      if (Result.isSuccess(outcome))
        return { status: "healthy" as const, info: outcome.success.accountInfo ?? null };
      const message = messageOf(outcome.failure, late);
      return {
        status: statusOf(outcome.failure),
        info: null,
        ...(message === undefined ? {} : { message }),
      };
    }).pipe(Effect.withSpan("sdk.accounts.checkCredentials"));

  return {
    checkCredentials,
    listHealth,
    health: (input: Parameters<Executor["accounts"]["health"]>[0]) =>
      report(storedAccount(db, input.account, input.owner), input.account, input.apps).pipe(
        Effect.withSpan("sdk.accounts.health"),
      ),
    check: (input: Parameters<Executor["accounts"]["check"]>[0]) =>
      Effect.gen(function* () {
        const [account, apps] = yield* inOrder(
          storedAccount(db, input.account, input.owner),
          input.apps.length === 0
            ? Effect.succeed<readonly App[]>([])
            : listApps({ ids: input.apps }),
        );
        yield* Effect.forEach(apps, (app) => checkApp(app, account), {
          concurrency: 4,
          discard: true,
        });
        return yield* report(Effect.succeed(account), account.id, input.apps).pipe(
          Effect.provideService(AccountHealthReadAhead, { apps }),
        );
      }).pipe(Effect.withSpan("sdk.accounts.check")),
  };
};

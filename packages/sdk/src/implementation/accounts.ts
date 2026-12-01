import { AccountWorkflowsActive } from "../contracts/account.ts";
import { AccountWebhookDependent, AccountWebhooksActive } from "../contracts/account.ts";
import { Clock, Data, Effect, Option, Redacted, Schema } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import {
  Account,
  AccountNotFound,
  type AccountSignIn,
  type ManagedAccountInputs,
} from "../contracts/account.ts";
import { OAuthGrant } from "../contracts/oauth.ts";
import type { Executor, ResourceLifecycle } from "../contracts/executor.ts";
import { Provider, ProviderNotFound } from "../contracts/provider.ts";
import {
  AccountId,
  JsonObject,
  StorageError,
  type OwnerId,
  type ProviderId,
} from "../contracts/shared.ts";
import { StoredAccount, type Credentials } from "../contracts/storage.ts";
import { query, transaction, type Query } from "./database.ts";
import { accountGrantId, accountIdentity } from "./account-identities.ts";
import { releaseAccountGrant } from "./oauth-grant-bindings.ts";
import { canonical, validateFields } from "./provider.ts";

const fingerprint = (bytes: Uint8Array) =>
  Effect.promise(async () =>
    Array.from(
      new Uint8Array(
        await globalThis.crypto.subtle.digest(
          "SHA-256",
          new Uint8Array(bytes) as Uint8Array<ArrayBuffer>,
        ),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join(""),
  );

class GuardsAsked extends Data.TaggedError("GuardsAsked") {}

class NewFormatLinked extends Data.TaggedError("NewFormatLinked") {}

export const storedAccount = (db: Query, account: AccountId, owner?: OwnerId) =>
  Effect.gen(function* () {
    const row = yield* query(() =>
      db.findFirst("accounts", {
        where: (b) =>
          b.and(b("id", "=", account), owner === undefined ? true : b("owner", "=", owner)),
      }),
    );
    if (row === null) return yield* Effect.fail(new AccountNotFound({ account }));
    return yield* Schema.decodeUnknownEffect(StoredAccount)(row).pipe(
      Effect.mapError(() => new StorageError()),
    );
  });

export const resumeWaitingSources = (tx: Query, account: AccountId) =>
  query(() =>
    tx.updateMany("webhookSources", {
      where: (b) =>
        b.and(b("account", "=", account), b("failure", "=", "accounts"), b("lease", "is", null)),
      set: { leaseUntil: new Date(0), retries: 0 },
    }),
  );

const webhookDependents = (tx: Query, account: AccountId) =>
  Effect.gen(function* () {
    const links = yield* query(() =>
      tx.findMany("webhookAccounts", {
        select: ["subscription"],
        where: (b) => b("account", "=", account),
      }),
    );
    if (links.length === 0) return [];
    const rows = yield* query(() =>
      tx.findMany("webhooks", {
        select: ["id", "app", "status", "sourceAccount"],
        where: (b) =>
          b.and(
            b(
              "id",
              "in",
              links.map((link) => link.subscription),
            ),
            b("status", "!=", "stopped"),
          ),
        orderBy: ["id", "asc"],
      }),
    );
    return yield* Schema.decodeUnknownEffect(Schema.Array(AccountWebhookDependent))(
      rows
        .filter((row) => row.status !== "disabled" || row.sourceAccount === account)
        .map((row) => ({ app: row.app, subscription: row.id, status: row.status })),
    ).pipe(Effect.mapError(() => new StorageError()));
  });

export const defaultLabel = (tx: Query, owner: OwnerId, provider: ProviderId) =>
  Effect.gen(function* () {
    const rows = yield* query(() =>
      tx.findMany("accounts", {
        select: ["label"],
        where: (b) => b.and(b("owner", "=", owner), b("provider", "=", provider)),
      }),
    );
    const labels = new Set(rows.map((row) => row.label));
    let label = "Default";
    for (let number = 2; labels.has(label); number++) label = `Default ${number}`;
    return label;
  });

export const ownedAccount = (db: Query, input: Parameters<Executor["accounts"]["get"]>[0]) =>
  storedAccount(db, input.account, input.owner);

export const lockedAccount = (tx: Query, input: Parameters<Executor["accounts"]["get"]>[0]) =>
  Effect.gen(function* () {
    const found = yield* ownedAccount(tx, input);
    yield* query(() =>
      tx.updateMany("accounts", {
        where: (b) => b("id", "=", found.id),
        set: { createdAt: found.createdAt },
      }),
    );
    return yield* ownedAccount(tx, input);
  });

export interface RemovedGrant {
  readonly account: AccountId;
  readonly owner: OwnerId;
  readonly provider: string;
  readonly encrypted: Uint8Array;
}

export const makeAccounts = (
  db: Query,
  credentials: Credentials,
  crypto: HostCrypto,
  lifecycle?: ResourceLifecycle,
  revokeRemoved?: (removed: RemovedGrant) => Effect.Effect<void>,
) => ({
  add: (input: typeof ManagedAccountInputs.add.Type) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        db.findFirst("providers", { where: (b) => b("id", "=", input.provider) }),
      );
      if (row === null)
        return yield* Effect.fail(new ProviderNotFound({ provider: input.provider }));
      const provider = yield* Schema.decodeUnknownEffect(Provider)(row).pipe(
        Effect.mapError(() => new StorageError()),
      );
      const fields = yield* validateFields(
        provider.id,
        provider.definition,
        input.method,
        input.fields,
      );
      const identity = {
        id: AccountId.make(`acc_${yield* crypto.random.uuidV4()}`),
        owner: input.owner,
        provider: provider.id,
        method: input.method,
        createdAt: new Date(yield* Clock.currentTimeMillis),
      };
      const encryptedCredentials = yield* credentials.encrypt(identity.id, fields);
      return yield* transaction(db, (tx) =>
        Effect.gen(function* () {
          const account = {
            ...identity,
            label: input.label ?? (yield* defaultLabel(tx, input.owner, provider.id)),
            description: input.description ?? null,
          };
          yield* query(() => tx.create("accounts", { ...account, encryptedCredentials }));
          if (lifecycle) yield* lifecycle.accountCreated(account);
          return account;
        }),
      );
    }).pipe(Effect.withSpan("sdk.accounts.add")),
  get: (input: Parameters<Executor["accounts"]["get"]>[0]) =>
    Effect.gen(function* () {
      const row = yield* ownedAccount(db, input);
      const identity = yield* accountIdentity(db, row, lifecycle);
      return yield* Schema.decodeUnknownEffect(Account)({
        ...row,
        ...(identity === undefined ? {} : { identity }),
      }).pipe(Effect.mapError(() => new StorageError()));
    }).pipe(Effect.withSpan("sdk.accounts.get")),
  provider: (input: Parameters<Executor["accounts"]["provider"]>[0]) =>
    Effect.gen(function* () {
      const account = yield* ownedAccount(db, input);
      const row = yield* query(() =>
        db.findFirst("providers", { where: (b) => b("id", "=", account.provider) }),
      );
      if (row === null) return yield* new ProviderNotFound({ provider: account.provider });
      return yield* Schema.decodeUnknownEffect(Provider)(row).pipe(
        Effect.mapError(() => new StorageError()),
      );
    }).pipe(Effect.withSpan("sdk.accounts.provider")),
  update: (input: Parameters<Executor["accounts"]["update"]>[0]) =>
    transaction(db, (tx) =>
      Effect.gen(function* () {
        const account = yield* ownedAccount(tx, input);
        const set = {
          ...(input.label === undefined ? {} : { label: input.label }),
          ...(input.description === undefined ? {} : { description: input.description }),
        };
        yield* query(() =>
          tx.updateMany("accounts", { where: (b) => b("id", "=", account.id), set }),
        );
        return yield* Schema.decodeUnknownEffect(Account)({ ...account, ...set }).pipe(
          Effect.mapError(() => new StorageError()),
        );
      }),
    ).pipe(Effect.withSpan("sdk.accounts.update")),
  replaceCredentials: (input: typeof ManagedAccountInputs.replaceCredentials.Type) =>
    transaction(db, (tx) =>
      Effect.gen(function* () {
        const account = yield* lockedAccount(tx, input);
        const row = yield* query(() =>
          tx.findFirst("providers", { where: (b) => b("id", "=", account.provider) }),
        );
        if (row === null) return yield* new ProviderNotFound({ provider: account.provider });
        const provider = yield* Schema.decodeUnknownEffect(Provider)(row).pipe(
          Effect.mapError(() => new StorageError()),
        );
        const fields = yield* validateFields(
          account.provider,
          provider.definition,
          account.method,
          input.fields,
        );
        const encryptedCredentials = yield* credentials.encrypt(account.id, fields);
        yield* query(() =>
          tx.updateMany("accounts", {
            where: (b) => b("id", "=", account.id),
            set: { encryptedCredentials, credentialGeneration: account.credentialGeneration + 1 },
          }),
        );
        yield* resumeWaitingSources(tx, account.id);
        return yield* Schema.decodeUnknownEffect(Account)(account).pipe(
          Effect.mapError(() => new StorageError()),
        );
      }),
    ).pipe(Effect.withSpan("sdk.accounts.replaceCredentials")),
  remove: (input: Parameters<Executor["accounts"]["remove"]>[0]) =>
    Effect.gen(function* () {
      const unlinking = lifecycle?.newFormatAccounts?.accountRemoving;
      const linked = lifecycle?.newFormatAccounts?.accountLinked;
      const unlinkFirst = Effect.gen(function* () {
        if (unlinking === undefined) return;
        const owned = yield* storedAccount(db, input.account, input.owner).pipe(
          Effect.catchTag("AccountNotFound", () => Effect.succeed(undefined)),
        );
        if (owned !== undefined) {
          const dependents = yield* webhookDependents(db, owned.id);
          if (dependents.length > 0)
            return yield* new AccountWebhooksActive({
              account: owned.id,
              dependents: { visible: dependents, hidden: 0 },
            });
          const workflow = yield* query(() =>
            db.findFirst("workflowAccounts", { where: (b) => b("account", "=", owned.id) }),
          );
          if (workflow !== null) return yield* new AccountWorkflowsActive({ account: owned.id });
          if (lifecycle) {
            const account = yield* Schema.decodeUnknownEffect(Account)(owned).pipe(
              Effect.mapError(() => new StorageError()),
            );
            yield* transaction(db, () =>
              Effect.andThen(lifecycle.accountRemoving(account), Effect.fail(new GuardsAsked())),
            ).pipe(Effect.catchTag("GuardsAsked", () => Effect.void));
          }
          yield* unlinking(owned.id).pipe(
            Effect.catchTag("StorageError", () =>
              Effect.logWarning("New-format apps could not unlink an account before its removal"),
            ),
          );
        }
      });
      const askLinked = unlinking !== undefined && linked !== undefined;
      if (unlinking !== undefined && !askLinked) yield* unlinkFirst;
      const removal = (checkLinked: boolean) =>
        transaction(db, (tx) =>
          Effect.gen(function* () {
            const row = yield* query(() =>
              tx.findFirst("accounts", {
                where: (b) =>
                  b.and(
                    b("id", "=", input.account),
                    input.owner === undefined ? true : b("owner", "=", input.owner),
                  ),
              }),
            );
            if (row !== null) {
              yield* query(() =>
                tx.updateMany("accounts", {
                  where: (b) => b("id", "=", row.id),
                  set: { createdAt: row.createdAt },
                }),
              );
              if (checkLinked && linked !== undefined && (yield* linked(row.id)))
                return yield* new NewFormatLinked();
              const dependents = yield* webhookDependents(tx, row.id);
              if (dependents.length > 0)
                return yield* new AccountWebhooksActive({
                  account: row.id,
                  dependents: { visible: dependents, hidden: 0 },
                });
              const workflow = yield* query(() =>
                tx.findFirst("workflowAccounts", { where: (b) => b("account", "=", row.id) }),
              );
              if (workflow !== null) return yield* new AccountWorkflowsActive({ account: row.id });
              if (lifecycle) {
                const account = yield* Schema.decodeUnknownEffect(Account)(row).pipe(
                  Effect.mapError(() => new StorageError()),
                );
                yield* lifecycle.accountRemoving(account);
              }
              yield* query(() =>
                tx.deleteMany("webhookSources", { where: (b) => b("account", "=", input.account) }),
              );
              yield* query(() =>
                tx.deleteMany("webhookAccounts", {
                  where: (b) => b("account", "=", input.account),
                }),
              );
              yield* query(() =>
                tx.deleteMany("accountChecks", { where: (b) => b("account", "=", input.account) }),
              );
              yield* query(() =>
                tx.deleteMany("accounts", { where: (b) => b("id", "=", input.account) }),
              );
              return yield* releaseAccountGrant(tx, row);
            }
            return undefined;
          }),
        );
      const removed = yield* removal(askLinked).pipe(
        Effect.catchTag("NewFormatLinked", () =>
          Effect.andThen(
            unlinkFirst,
            removal(false).pipe(
              Effect.catchTag("NewFormatLinked", () =>
                Effect.die(new Error("A removal that skips the link check cannot find links")),
              ),
            ),
          ),
        ),
      );
      if (removed !== undefined && revokeRemoved !== undefined) yield* revokeRemoved(removed);
      return { account: input.account };
    }).pipe(Effect.withSpan("sdk.accounts.remove")),
  list: (input: Parameters<Executor["accounts"]["list"]>[0]) =>
    Effect.gen(function* () {
      const rows = yield* query(() =>
        db.findMany("accounts", {
          select: [
            "id",
            "provider",
            "method",
            "label",
            "description",
            "owner",
            "createdAt",
            "identityId",
          ],
          where: (b) =>
            b.and(
              b("owner", "=", input.owner),
              input.provider === undefined ? true : b("provider", "=", input.provider),
            ),
          orderBy: ["id", "asc"],
        }),
      );
      const identified = yield* Effect.forEach(rows, (row) =>
        Effect.gen(function* () {
          const identity = yield* accountIdentity(db, row, lifecycle);
          return { ...row, ...(identity === undefined ? {} : { identity }) };
        }),
      );
      return yield* Schema.decodeUnknownEffect(Schema.Array(Account))(identified).pipe(
        Effect.mapError(() => new StorageError()),
      );
    }).pipe(Effect.withSpan("sdk.accounts.list")),
  providers: (input: Parameters<Executor["accounts"]["providers"]>[0]) =>
    Effect.gen(function* () {
      const used = new Set(
        (yield* query(() =>
          db.findMany("accounts", {
            select: ["provider"],
            where: (b) => b("owner", "=", input.owner),
          }),
        )).map((row) => row.provider),
      );
      if (used.size === 0) return [];
      const rows = yield* query(() =>
        db.findMany("providers", {
          where: (b) => b("id", "in", [...used]),
          orderBy: ["id", "asc"],
        }),
      );
      return yield* Schema.decodeUnknownEffect(Schema.Array(Provider))(rows).pipe(
        Effect.mapError(() => new StorageError()),
      );
    }).pipe(Effect.withSpan("sdk.accounts.providers")),
  signIn: (input: Parameters<Executor["accounts"]["signIn"]>[0]) =>
    Effect.gen(function* () {
      const account = yield* ownedAccount(db, input);
      let credentialsFingerprint = yield* fingerprint(Redacted.value(account.encryptedCredentials));
      const unavailable: AccountSignIn = { state: "unavailable", credentialsFingerprint };
      const row = yield* query(() =>
        db.findFirst("providers", { where: (b) => b("id", "=", account.provider) }),
      );
      if (row === null) return unavailable;
      const provider = yield* Schema.decodeUnknownEffect(Provider)(row).pipe(
        Effect.mapError(() => new StorageError()),
      );
      const method = provider.definition.auth[account.method];
      if (method === undefined) return unavailable;
      if (method.type === "secrets")
        return {
          state: "saved",
          reconnectAt: null,
          credentialsFingerprint,
        } satisfies AccountSignIn;
      const grant = yield* query(() =>
        db.findFirst("oauthGrants", { where: (b) => b("id", "=", accountGrantId(account)) }),
      );
      if (grant !== null) credentialsFingerprint = yield* fingerprint(grant.encrypted);
      if (grant === null || grant.status === "reconnect")
        return { state: "reconnect", credentialsFingerprint } satisfies AccountSignIn;
      const decoded = yield* credentials
        .decrypt(accountGrantId(account), Redacted.make(grant.encrypted))
        .pipe(
          Effect.flatMap((value) => Schema.decodeUnknownEffect(OAuthGrant)(Redacted.value(value))),
          Effect.option,
        );
      if (decoded._tag === "None") return unavailable;
      const saved = decoded.value;
      const reconnectAt =
        saved.grant !== "client_credentials" &&
        saved.refreshToken === undefined &&
        saved.expiresAt !== undefined
          ? new Date(saved.expiresAt)
          : null;
      const now = yield* Clock.currentTimeMillis;
      return reconnectAt !== null && reconnectAt.getTime() <= now
        ? ({ state: "reconnect", credentialsFingerprint } satisfies AccountSignIn)
        : ({ state: "saved", reconnectAt, credentialsFingerprint } satisfies AccountSignIn);
    }).pipe(Effect.withSpan("sdk.accounts.signIn")),
});

export const credentialsReadable = (db: Query, credentials: Credentials) => (account: AccountId) =>
  Effect.gen(function* () {
    const stored = yield* storedAccount(db, account).pipe(
      Effect.map(Option.some),
      Effect.catchTag("AccountNotFound", () => Effect.succeed(Option.none<StoredAccount>())),
    );
    if (Option.isNone(stored)) return false;
    const fields = yield* credentials
      .decrypt(account, stored.value.encryptedCredentials)
      .pipe(Effect.option);
    if (Option.isNone(fields)) return false;
    const row = yield* query(() =>
      db.findFirst("providers", { where: (b) => b("id", "=", stored.value.provider) }),
    );
    if (row === null) return false;
    const provider = yield* Schema.decodeUnknownEffect(Provider)(row).pipe(
      Effect.mapError(() => new StorageError()),
    );
    const method = provider.definition.auth[stored.value.method];
    if (method === undefined) return false;
    if (method.type === "secrets") return true;
    const grant = yield* query(() =>
      db.findFirst("oauthGrants", { where: (b) => b("id", "=", accountGrantId(stored.value)) }),
    );
    if (grant === null) return false;
    const decoded = yield* credentials
      .decrypt(accountGrantId(stored.value), Redacted.make(grant.encrypted))
      .pipe(
        Effect.flatMap((value) => Schema.decodeUnknownEffect(OAuthGrant)(Redacted.value(value))),
        Effect.option,
      );
    return Option.isSome(decoded);
  }).pipe(Effect.withSpan("sdk.accounts.credentialsReadable"));

export const moveImportedAccount =
  (db: Query) =>
  (input: {
    readonly account: AccountId;
    readonly provider: ProviderId;
    readonly method: string;
  }) =>
    Effect.gen(function* () {
      const stored = yield* storedAccount(db, input.account).pipe(
        Effect.map(Option.some),
        Effect.catchTag("AccountNotFound", () => Effect.succeed(Option.none<StoredAccount>())),
      );
      if (Option.isNone(stored) || stored.value.provider === input.provider) return false;
      const account = stored.value;
      const methodOf = (provider: ProviderId, method: string) =>
        Effect.gen(function* () {
          const row = yield* query(() =>
            db.findFirst("providers", { where: (b) => b("id", "=", provider) }),
          );
          if (row === null) return undefined;
          const { definition } = yield* Schema.decodeUnknownEffect(Provider)(row).pipe(
            Effect.mapError(() => new StorageError()),
          );
          if (!Object.hasOwn(definition.auth, method)) return undefined;
          const json = yield* Schema.decodeUnknownEffect(JsonObject)(definition.auth[method]).pipe(
            Effect.mapError(() => new StorageError()),
          );
          return canonical(json);
        });
      const from = yield* methodOf(account.provider, account.method);
      const to = yield* methodOf(input.provider, input.method);
      if (from === undefined || from !== to) return false;
      yield* query(() =>
        db.updateMany("accounts", {
          where: (b) =>
            b.and(
              b("id", "=", input.account),
              b("provider", "=", account.provider),
              b("method", "=", account.method),
            ),
          set: { provider: input.provider, method: input.method },
        }),
      );
      return yield* storedAccount(db, input.account).pipe(
        Effect.map((moved) => moved.provider === input.provider && moved.method === input.method),
        Effect.catchTag("AccountNotFound", () => Effect.succeed(false)),
      );
    }).pipe(Effect.withSpan("sdk.accounts.moveImportedAccount"));

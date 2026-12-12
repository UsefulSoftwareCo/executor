import { Array as Arr, Clock, Data, Effect, Redacted, Schema } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import {
  Account,
  AccountNotFound,
  AccountSubjectInUse,
  AccountWebhookDependent,
  AccountWebhooksActive,
  AccountWorkflowsActive,
  type AccountSignIn,
  type ManagedAccountInputs,
} from "../contracts/account.ts";
import {
  hasOboGrant,
  isDirectOAuthGrant,
  isFirstPartyGrant,
  OAuthGrant,
} from "../contracts/oauth.ts";
import type { Executor, ResourceLifecycle } from "../contracts/executor.ts";
import type { OAuthSubjectAccountOption } from "../contracts/oauth-clients.ts";
import { Provider, ProviderNotFound, providerMethod } from "../contracts/provider.ts";
import { AccountId, StorageError, type OwnerId, type ProviderId } from "../contracts/shared.ts";
import { StoredAccount, type Credentials } from "../contracts/storage.ts";
import { query, transaction, type Query } from "./database.ts";
import { validateFields } from "./provider.ts";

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

export const storedAccountMetadata = (db: Query, account: AccountId, owner?: OwnerId) =>
  Effect.gen(function* () {
    const row = yield* query(() =>
      db.findFirst("accounts", {
        select: ["id", "provider", "method", "label", "description", "owner", "createdAt"],
        where: (b) =>
          b.and(b("id", "=", account), owner === undefined ? true : b("owner", "=", owner)),
      }),
    );
    if (row === null) return yield* Effect.fail(new AccountNotFound({ account }));
    return yield* Schema.decodeUnknownEffect(Account)(row).pipe(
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

const subjectAccountDependents = (tx: Query, account: AccountId) =>
  query(() =>
    tx.findMany("oauthGrants", {
      select: ["id"],
      where: (b) => b("subjectAccount", "=", account),
      orderBy: ["id", "asc"],
    }),
  ).pipe(
    Effect.flatMap((rows) =>
      Schema.decodeUnknownEffect(Schema.Array(AccountId))(rows.map((row) => row.id)).pipe(
        Effect.mapError(() => new StorageError()),
      ),
    ),
  );

export const renewsItself = (grant: OAuthGrant, subjectAccount: AccountId | null) =>
  grant.grant === "client_credentials" ||
  grant.refreshToken !== undefined ||
  (hasOboGrant(grant) && subjectAccount !== null);

export const grantRenewable = (db: Query, grant: OAuthGrant, subjectAccount: AccountId | null) =>
  !renewsItself(grant, subjectAccount)
    ? Effect.succeed(false)
    : hasOboGrant(grant) && grant.refreshToken === undefined
      ? subjectAccountsSignedIn(db, subjectAccount)
      : Effect.succeed(true);

const subjectAccountsSignedIn = (db: Query, subject: AccountId | null) =>
  Effect.gen(function* () {
    const seen = new Set<AccountId>();
    let cursor = subject;
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor);
      const account = cursor;
      const grant = yield* query(() =>
        db.findFirst("oauthGrants", { where: (b) => b("id", "=", account) }),
      );
      if (grant === null || grant.status === "reconnect") return false;
      cursor = grant.subjectAccount;
    }
    return cursor === null;
  });

const savedGrant = (credentials: Credentials, account: AccountId, encrypted: Uint8Array) =>
  credentials.decrypt(account, Redacted.make(encrypted)).pipe(
    Effect.flatMap((value) => Schema.decodeUnknownEffect(OAuthGrant)(Redacted.value(value))),
    Effect.option,
  );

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

export const ownedAccountMetadata = (
  db: Query,
  input: Parameters<Executor["accounts"]["get"]>[0],
) => storedAccountMetadata(db, input.account, input.owner);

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
    ownedAccountMetadata(db, input).pipe(Effect.withSpan("sdk.accounts.get")),
  provider: (input: Parameters<Executor["accounts"]["provider"]>[0]) =>
    Effect.gen(function* () {
      const account = yield* ownedAccountMetadata(db, input);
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
          const subjectDependents = yield* subjectAccountDependents(db, owned.id);
          if (Arr.isReadonlyArrayNonEmpty(subjectDependents))
            return yield* new AccountSubjectInUse({
              account: owned.id,
              dependents: subjectDependents,
            });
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
              const subjectDependents = yield* subjectAccountDependents(tx, row.id);
              if (Arr.isReadonlyArrayNonEmpty(subjectDependents))
                return yield* new AccountSubjectInUse({
                  account: row.id,
                  dependents: subjectDependents,
                });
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
              const grant = yield* query(() =>
                tx.findFirst("oauthGrants", { where: (b) => b("id", "=", input.account) }),
              );
              yield* query(() =>
                tx.deleteMany("oauthGrants", { where: (b) => b("id", "=", input.account) }),
              );
              yield* query(() =>
                tx.deleteMany("accountChecks", { where: (b) => b("account", "=", input.account) }),
              );
              yield* query(() =>
                tx.deleteMany("accounts", { where: (b) => b("id", "=", input.account) }),
              );
              return grant === null
                ? undefined
                : {
                    account: row.id,
                    owner: row.owner,
                    provider: row.provider,
                    encrypted: grant.encrypted,
                  };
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
  subjectAccounts: (input: Parameters<Executor["accounts"]["subjectAccounts"]>[0]) =>
    Effect.gen(function* () {
      const owned =
        input.accounts.length === 0
          ? []
          : yield* query(() =>
              db.findMany("accounts", {
                select: ["id"],
                where: (b) => b.and(b("owner", "=", input.owner), b("id", "in", input.accounts)),
              }),
            );
      const rows =
        owned.length === 0
          ? []
          : yield* query(() =>
              db.findMany("oauthGrants", {
                select: ["id", "subjectAccount"],
                where: (b) =>
                  b.and(
                    b(
                      "id",
                      "in",
                      owned.map((account) => account.id),
                    ),
                    b("subjectAccount", "is not", null),
                  ),
              }),
            );
      const subjects = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Tuple([AccountId, AccountId])),
      )(rows.map((row) => [row.id, row.subjectAccount])).pipe(
        Effect.mapError(() => new StorageError()),
      );
      return new Map(subjects);
    }).pipe(Effect.withSpan("sdk.accounts.subjectAccounts")),
  subjectAccountOptions: (input: Parameters<Executor["accounts"]["subjectAccountOptions"]>[0]) =>
    Effect.gen(function* () {
      const among = input.accounts;
      if (among?.length === 0) return [];
      const accounts = yield* query(() =>
        db.findMany("accounts", {
          select: ["id", "provider", "method", "label", "description", "owner", "createdAt"],
          where: (b) =>
            b.and(b("owner", "=", input.owner), among === undefined ? true : b("id", "in", among)),
          orderBy: ["id", "asc"],
        }),
      ).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Account))),
        Effect.mapError(() => new StorageError()),
      );
      if (accounts.length === 0) return [];
      const providers = yield* query(() =>
        db.findMany("providers", {
          where: (b) => b("id", "in", [...new Set(accounts.map((account) => account.provider))]),
        }),
      ).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Provider))),
        Effect.mapError(() => new StorageError()),
      );
      const definitions = new Map(providers.map((provider) => [provider.id, provider.definition]));
      const grants = new Map(
        (yield* query(() =>
          db.findMany("oauthGrants", {
            where: (b) =>
              b(
                "id",
                "in",
                accounts.map((account) => account.id),
              ),
          }),
        )).map((row) => [row.id, row]),
      );
      const leadsTo = (from: AccountId, target: AccountId) => {
        const seen = new Set<string>();
        let cursor: string | null = from;
        while (cursor !== null && cursor !== target && !seen.has(cursor)) {
          seen.add(cursor);
          cursor = grants.get(cursor)?.subjectAccount ?? null;
        }
        return cursor === target;
      };
      const options: Array<OAuthSubjectAccountOption> = [];
      for (const account of accounts) {
        const definition = definitions.get(account.provider);
        const method = definition && providerMethod(definition, account.method);
        const row = grants.get(account.id);
        if (
          definition === undefined ||
          method?.type !== "oauth2" ||
          row === undefined ||
          row.status === "reconnect" ||
          (input.reconnect !== undefined && leadsTo(account.id, input.reconnect))
        )
          continue;
        if (input.field === "id_token" || !isDirectOAuthGrant(method.grant)) {
          const grant = yield* savedGrant(credentials, account.id, row.encrypted);
          if (grant._tag === "None" || isFirstPartyGrant(grant.value)) continue;
          if (
            input.field === "id_token" &&
            (method.grant === "client_credentials" ||
              method.scopes?.includes("openid") !== true ||
              !renewsItself(grant.value, row.subjectAccount))
          )
            continue;
        }
        options.push({
          id: account.id,
          label: account.label,
          provider: account.provider,
          providerName: definition.name,
        });
      }
      return options;
    }).pipe(Effect.withSpan("sdk.accounts.subjectAccountOptions")),
  list: (input: Parameters<Executor["accounts"]["list"]>[0]) =>
    Effect.gen(function* () {
      const rows = yield* query(() =>
        db.findMany("accounts", {
          select: ["id", "provider", "method", "label", "description", "owner", "createdAt"],
          where: (b) =>
            b.and(
              b("owner", "=", input.owner),
              input.provider === undefined ? true : b("provider", "=", input.provider),
            ),
          orderBy: ["id", "asc"],
        }),
      );
      return yield* Schema.decodeUnknownEffect(Schema.Array(Account))(rows).pipe(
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
      const credentialsFingerprint = yield* fingerprint(
        Redacted.value(account.encryptedCredentials),
      );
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
        db.findFirst("oauthGrants", { where: (b) => b("id", "=", account.id) }),
      );
      if (grant === null || grant.status === "reconnect")
        return { state: "reconnect", credentialsFingerprint } satisfies AccountSignIn;
      const decoded = yield* savedGrant(credentials, account.id, grant.encrypted);
      if (decoded._tag === "None") return unavailable;
      const saved = decoded.value;
      const reconnectAt =
        saved.expiresAt !== undefined && !(yield* grantRenewable(db, saved, grant.subjectAccount))
          ? new Date(saved.expiresAt)
          : null;
      const now = yield* Clock.currentTimeMillis;
      return reconnectAt !== null && reconnectAt.getTime() <= now
        ? ({ state: "reconnect", credentialsFingerprint } satisfies AccountSignIn)
        : ({ state: "saved", reconnectAt, credentialsFingerprint } satisfies AccountSignIn);
    }).pipe(Effect.withSpan("sdk.accounts.signIn")),
});

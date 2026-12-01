import { Clock, Effect, Redacted, Schema } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import type { ResourceLifecycle } from "../contracts/executor.ts";
import {
  type CreateAccountConnection,
  type GetAccountConnection,
  type SubmitAccountConnection,
} from "../contracts/account-connection.ts";
import { Account } from "../contracts/account.ts";
import { AccountSelectionInvalid } from "../contracts/apps.ts";
import { AuthMethodInvalid, Provider, ProviderNotFound } from "../contracts/provider.ts";
import { StorageError, AccountConnectionId } from "../contracts/shared.ts";
import { StoredConnectionTarget, type Credentials } from "../contracts/storage.ts";
import { makeAccounts, ownedAccount } from "./accounts.ts";
import {
  type ConnectionRow,
  readConnection,
  requireOpen,
  checkBeforeLink,
  finishConnection,
  needsCheck,
  savedAfterCheck,
  wantsCheck,
  lockConnection,
} from "./connection-state.ts";
import {
  captureConnectionTarget,
  requireTargetProvider,
  targetProvider,
} from "./connection-target.ts";
import { canonical } from "./provider.ts";
import { query, transaction, type Query } from "./database.ts";

export const makeAccountConnections = (
  db: Query,
  credentials: Credentials,
  crypto: HostCrypto,
  lifecycle?: ResourceLifecycle,
) => {
  const provider = (id: typeof Provider.Type.id) =>
    Effect.gen(function* () {
      const row = yield* query(() => db.findFirst("providers", { where: (b) => b("id", "=", id) }));
      if (row === null) return yield* new ProviderNotFound({ provider: id });
      return yield* Schema.decodeUnknownEffect(Provider)(row).pipe(
        Effect.mapError(() => new StorageError()),
      );
    });
  const describe = (
    row: Pick<ConnectionRow, "id" | "owner" | "target" | "createdAt" | "expiresAt" | "state"> &
      Partial<Pick<ConnectionRow, "sourceAccount" | "additionalConnections">>,
    provider: Provider,
    reconnectAccount: Account | null,
  ) => ({
    id: row.id,
    owner: row.owner,
    provider,
    reconnectAccount,
    target: {
      app: row.target.app,
      requirement: row.target.requirement,
      name: row.target.name,
      ...(row.target.format === "new" ? { format: "new" as const } : {}),
    },
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    state: row.state,
    ...(row.sourceAccount == null ? {} : { sourceAccount: row.sourceAccount }),
    ...(row.additionalConnections === undefined || row.additionalConnections.length === 0
      ? {}
      : { additionalConnections: row.additionalConnections }),
  });
  const show = (row: ConnectionRow, shown: Provider | undefined) =>
    Effect.gen(function* () {
      return describe(
        row,
        shown ?? (yield* provider(row.provider)),
        row.reconnectAccount === null
          ? null
          : yield* makeAccounts(db, credentials, crypto, lifecycle).get({
              account: row.reconnectAccount,
              owner: row.owner,
            }),
      );
    });
  const endedProvider = (row: ConnectionRow) =>
    targetProvider(db, row.target, row.provider, lifecycle?.newFormatAccounts);
  const get = (input: typeof GetAccountConnection.Type) =>
    Effect.gen(function* () {
      const row = yield* readConnection(db, input);
      return yield* show(
        row,
        row.state.status === "pending"
          ? yield* requireTargetProvider(db, row, lifecycle?.newFormatAccounts)
          : yield* endedProvider(row),
      );
    });
  return {
    get,
    create: (input: typeof CreateAccountConnection.Type) =>
      Effect.gen(function* () {
        const destination = yield* captureConnectionTarget(db, input, lifecycle?.newFormatAccounts);
        const resolved = yield* provider(destination.provider);
        let reconnectAccount: Account | null = null;
        if (input.account !== undefined) {
          const account = yield* ownedAccount(db, { account: input.account, owner: input.owner });
          if (account.provider !== resolved.id)
            return yield* new AccountSelectionInvalid({
              app: input.target.app,
              slot: input.target.requirement,
              reason: "provider_mismatch",
            });
          reconnectAccount = yield* Schema.decodeUnknownEffect(Account)(account).pipe(
            Effect.mapError(() => new StorageError()),
          );
        }
        const id = AccountConnectionId.make(`con_${yield* crypto.random.uuidV4()}`);
        const now = yield* Clock.currentTimeMillis;
        const target = yield* Schema.encodeEffect(StoredConnectionTarget)(
          destination.snapshot,
        ).pipe(Effect.mapError(() => new StorageError()));
        const created = {
          id,
          owner: input.owner,
          target: destination.snapshot,
          createdAt: new Date(now),
          expiresAt: new Date(now + 30 * 60_000),
          state: { status: "pending" as const },
        };
        yield* query(() =>
          db.create("accountConnections", {
            ...created,
            provider: resolved.id,
            target,
            reconnectAccount: input.account ?? null,
            oauthAttempt: null,
            revision: id,
          }),
        );
        const shown = yield* targetProvider(
          db,
          destination.snapshot,
          resolved.id,
          lifecycle?.newFormatAccounts,
        );
        return describe(created, shown ?? resolved, reconnectAccount);
      }).pipe(Effect.withSpan("sdk.connections.create")),
    cancel: (input: typeof GetAccountConnection.Type) =>
      transaction(db, (tx) =>
        Effect.gen(function* () {
          const before = yield* readConnection(tx, input);
          const ids = [before.id, ...before.additionalConnections.map((entry) => entry.connection)];
          const locked = yield* Effect.forEach([...new Set(ids)].sort(), (connection) =>
            lockConnection(tx, { connection, owner: before.owner }, crypto),
          );
          const row = locked.find((entry) => entry.id === before.id);
          if (row === undefined) return yield* new StorageError();
          if (row.state.status === "pending") {
            if (
              row.oauthAttempt !== before.oauthAttempt ||
              canonical(row.additionalConnections) !== canonical(before.additionalConnections)
            )
              return yield* new StorageError();
            for (const current of locked)
              if (
                current.state.status === "pending" &&
                (current.id === row.id ||
                  (row.oauthAttempt !== null && current.oauthAttempt === row.oauthAttempt))
              )
                yield* query(() =>
                  tx.updateMany("accountConnections", {
                    where: (b) => b("id", "=", current.id),
                    set: { state: { status: "cancelled" }, oauthAttempt: null },
                  }),
                );
          }
          const cancelled = yield* readConnection(db, input);
          return yield* show(cancelled, yield* endedProvider(cancelled));
        }),
      ).pipe(Effect.withSpan("sdk.connections.cancel")),
    submit: (input: typeof SubmitAccountConnection.Type) =>
      savedAfterCheck(
        (check, checked) =>
          transaction(db, (tx) =>
            Effect.gen(function* () {
              const saved = yield* lockConnection(tx, input, crypto);
              if (saved.state.status === "completed") return saved.state.account;
              const row = yield* requireOpen(input, saved);
              if (!checked && wantsCheck(lifecycle?.newFormatAccounts, row)) return needsCheck;
              yield* requireTargetProvider(tx, row, lifecycle?.newFormatAccounts);
              const accounts = makeAccounts(tx, credentials, crypto, lifecycle);
              let account;
              if (row.reconnectAccount !== null) {
                const existing = yield* accounts.get({
                  account: row.reconnectAccount,
                  owner: row.owner,
                });
                if (existing.method !== input.method)
                  return yield* new AuthMethodInvalid({
                    provider: row.provider,
                    method: input.method,
                  });
                account = yield* accounts.replaceCredentials({
                  account: existing.id,
                  owner: row.owner,
                  fields: input.fields,
                });
              } else
                account = yield* accounts.add({
                  owner: row.owner,
                  provider: row.provider,
                  method: input.method,
                  ...(input.label === undefined ? {} : { label: input.label }),
                  fields: input.fields,
                });
              if (lifecycle)
                yield* lifecycle.connectionCompleting({
                  id: row.id,
                  owner: row.owner,
                  reconnectAccount: row.reconnectAccount,
                  target: { app: row.target.app, requirement: row.target.requirement },
                });
              yield* finishConnection(tx, row, account, lifecycle, check);
              return account;
            }),
          ),
        checkBeforeLink(
          db,
          lifecycle?.newFormatAccounts,
          input,
          input.method,
          Redacted.value(input.fields),
        ),
      ).pipe(Effect.withSpan("sdk.connections.submit")),
  };
};

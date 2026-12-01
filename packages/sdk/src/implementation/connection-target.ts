import { Effect } from "effect";
import {
  AccountConnectionRefused,
  AccountConnectionTargetChanged,
  type CreateAccountConnection,
} from "../contracts/account-connection.ts";
import { AccountProvisioned, connectableMethods } from "../contracts/provider.ts";
import { AccountSelectionInvalid, AppNotFound } from "../contracts/apps.ts";
import type { Account } from "../contracts/account.ts";
import type { ResourceLifecycle } from "../contracts/executor.ts";
import type { NewFormatAccounts, NewFormatRequirement } from "../contracts/new-format-accounts.ts";
import { StorageError, type AccountConnectionId, type ProviderId } from "../contracts/shared.ts";
import type { StoredApp, StoredConnectionTarget } from "../contracts/storage.ts";
import { lockApp, storedApp, storedVersion } from "./apps.ts";
import { query, type Query } from "./database.ts";

type TargetFormat = NonNullable<StoredConnectionTarget["format"]> | "old";

const requirementOf = (
  db: Query,
  newFormat: NewFormatAccounts | undefined,
  app: StoredApp,
  name: string,
) =>
  Effect.gen(function* () {
    if (app.activeVersion === null && newFormat !== undefined) {
      const declared = yield* newFormat.requirement({ id: app.id, owner: app.owner }, name);
      if (declared !== undefined) return { declared, format: "new" as TargetFormat };
    }
    const version = yield* storedVersion(db, app);
    const required: NewFormatRequirement | null = Object.hasOwn(version.requirements.accounts, name)
      ? (version.requirements.accounts[name] ?? null)
      : null;
    return { declared: required, format: "old" as TargetFormat };
  });

const formatOf = (target: StoredConnectionTarget): TargetFormat => target.format ?? "old";

export const captureConnectionTarget = (
  db: Query,
  input: Pick<typeof CreateAccountConnection.Type, "owner" | "target">,
  newFormat?: NewFormatAccounts,
) =>
  Effect.gen(function* () {
    const target = input.target;
    const app = yield* storedApp(db, { app: target.app });
    if (app.owner !== input.owner) return yield* new AppNotFound({ app: target.app });
    const found = yield* requirementOf(db, newFormat, app, target.requirement).pipe(
      Effect.catchTags({
        VersionNotFound: () => Effect.fail(new StorageError()),
        AppNotDeployed: () => Effect.fail(new StorageError()),
      }),
    );
    const requirement = found.declared;
    const invalid = (reason: AccountSelectionInvalid["reason"]) =>
      new AccountSelectionInvalid({ app: app.id, slot: target.requirement, reason });
    if (requirement === null) return yield* invalid("unknown_slot");
    if (connectableMethods(requirement.definition).length === 0)
      return yield* new AccountProvisioned({ provider: requirement.provider });
    if (target.scope !== undefined && target.scope !== requirement.scope)
      return yield* new AccountConnectionTargetChanged({
        app: app.id,
        requirement: target.requirement,
      });
    const snapshot: StoredConnectionTarget = {
      app: target.app,
      requirement: target.requirement,
      scope: requirement.scope,
      name: app.name,
      owner: app.owner,
      ...(found.format === "new" ? { format: "new" as const } : {}),
    };
    return { provider: requirement.provider, snapshot };
  });

export const targetProvider = (
  db: Query,
  target: StoredConnectionTarget,
  provider: ProviderId,
  newFormat?: NewFormatAccounts,
) =>
  Effect.gen(function* () {
    const app = yield* storedApp(db, { app: target.app, owner: target.owner }).pipe(
      Effect.catchTag("AppNotFound", () => Effect.succeed(undefined)),
    );
    if (app === undefined) return undefined;
    const found = yield* requirementOf(db, newFormat, app, target.requirement).pipe(
      Effect.catchTags({
        VersionNotFound: () => Effect.succeed(undefined),
        AppNotDeployed: () => Effect.succeed(undefined),
      }),
    );
    if (found === undefined || found.format !== formatOf(target)) return undefined;
    const required = found.declared ?? undefined;
    return required?.provider === provider && required.scope === target.scope
      ? { id: provider, definition: required.definition }
      : undefined;
  });

export const requireTargetProvider = (
  db: Query,
  row: { readonly target: StoredConnectionTarget; readonly provider: ProviderId },
  newFormat?: NewFormatAccounts,
) =>
  Effect.gen(function* () {
    const shown = yield* targetProvider(db, row.target, row.provider, newFormat);
    if (shown === undefined)
      return yield* new AccountConnectionTargetChanged({
        app: row.target.app,
        requirement: row.target.requirement,
      });
    return shown;
  });

export const applyConnectionTarget = (
  db: Query,
  connection: AccountConnectionId,
  target: StoredConnectionTarget,
  provider: ProviderId,
  account: Account,
  lifecycle: ResourceLifecycle | undefined,
) =>
  Effect.gen(function* () {
    const changed = () =>
      new AccountConnectionTargetChanged({ app: target.app, requirement: target.requirement });
    const app = yield* lockApp(db, { app: target.app, owner: target.owner }).pipe(
      Effect.catchTag("AppNotFound", () => Effect.fail(changed())),
    );
    if (account.owner !== app.owner) return yield* new AccountConnectionRefused(target);
    const newFormat = lifecycle?.newFormatAccounts;
    const found = yield* requirementOf(db, newFormat, app, target.requirement).pipe(
      Effect.catchTags({
        VersionNotFound: () => Effect.fail(changed()),
        AppNotDeployed: () => Effect.fail(changed()),
      }),
    );
    const required = found.declared;
    if (
      found.format !== formatOf(target) ||
      required === null ||
      required.provider !== provider ||
      required.provider !== account.provider ||
      required.scope !== target.scope
    )
      return yield* changed();
    if (found.format === "new" && newFormat !== undefined)
      return yield* newFormat.connected({
        connection,
        app: { id: app.id, owner: app.owner },
        requirement: target.requirement,
        scope: target.scope,
        account: { id: account.id, owner: account.owner },
      });
    yield* query(() =>
      db.updateMany("accounts", {
        where: (b) => b("id", "=", account.id),
        set: { allowedHosts: required.definition.hosts ?? null },
      }),
    );
    if (lifecycle !== undefined)
      yield* lifecycle.appAccountConnected({
        connection,
        app: app.id,
        requirement: target.requirement,
        scope: target.scope,
        account,
      });
  });

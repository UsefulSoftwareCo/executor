import { Effect, Redacted } from "effect";
import type { SqlClient } from "effect/sql";
import {
  StorageError,
  type AccountCheckRefused,
  type AccountCheckWarning,
  type AccountId,
  type AppId,
  type Executor,
  type OwnerId,
} from "@executor-js/sdk/core";
import { activeDescription, checkOnce, credentialOf, declarationOf } from "./accounts.ts";
import type { Doorbell } from "./account-events.ts";

export type CheckSaved = (input: {
  readonly app: { readonly id: AppId; readonly owner: OwnerId };
  readonly requirement: string;
  readonly account: string;
  readonly subject: string;
}) => Effect.Effect<AccountCheckWarning | undefined, StorageError | AccountCheckRefused>;

const couldNotRun = {
  kind: "unverified",
  message: "The check could not run.",
} satisfies AccountCheckWarning;

export const makeCheckSaved =
  (options: {
    readonly sql: SqlClient.SqlClient;
    readonly executor: Executor;
    readonly doorbell: Doorbell;
  }): CheckSaved =>
  (input) =>
    Effect.gen(function* () {
      const description = yield* activeDescription(options.sql, input.app.id).pipe(
        Effect.mapError(() => new StorageError()),
      );
      const declaration =
        description === undefined ? undefined : declarationOf(description, input.requirement);
      if (declaration === undefined || declaration.provider.checked !== true) return undefined;
      const resolved = yield* options.executor.brokeredAccounts
        .resolveForLink({
          app: input.app,
          requirement: input.requirement,
          account: input.account as AccountId,
        })
        .pipe(Effect.option);
      if (resolved._tag === "None") return couldNotRun;
      const credential = credentialOf(declaration, resolved.value.method, "", resolved.value);
      if (credential === undefined) return couldNotRun;
      const raw = Redacted.value(resolved.value.fields) as Record<string, unknown>;
      return yield* checkOnce(
        options.doorbell,
        {
          app: input.app.id,
          requirement: input.requirement,
          owner:
            declaration.owner === "app" ? { kind: "app" } : { kind: "user", userId: input.subject },
        },
        credential,
        Object.values(raw).filter((value): value is string => typeof value === "string"),
      );
    });

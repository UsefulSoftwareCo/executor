import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import {
  StorageError,
  type AccountCheckRefused,
  type AccountCheckWarning,
  type AccountConnectionRefused,
  type AppId,
  type OwnerId,
} from "@executor-js/sdk/core";
import type { Broker } from "./accounts.ts";
import type { CheckSaved } from "./check-saved.ts";
import type { PagesLinks } from "./pages.ts";
import type { AppsHost } from "./host-process.ts";

export const AgentLinkCheck = Schema.Struct({
  kind: Schema.String,
  message: Schema.NullOr(Schema.String),
});
export type AgentLinkCheck = typeof AgentLinkCheck.Type;

export interface AgentLink {
  readonly requirement: string;
  readonly account: string;
  readonly createdAt: Date;
  readonly check?: AgentLinkCheck;
}

export type AgentLinkOwner =
  | { readonly kind: "app" }
  | { readonly kind: "user"; readonly userId: string };

const Row = Schema.Struct({
  requirement: Schema.String,
  account: Schema.String,
  createdAt: Schema.Date,
  health: Schema.NullOr(Schema.String),
  kind: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
});

export interface AgentAccounts {
  readonly links: (input: {
    readonly app: AppId;
    readonly owner: AgentLinkOwner;
    readonly requirement?: string | undefined;
  }) => Effect.Effect<ReadonlyArray<AgentLink>, StorageError>;
  readonly unlink: (input: {
    readonly app: AppId;
    readonly owner: AgentLinkOwner;
    readonly requirement: string;
    readonly account: string;
  }) => Effect.Effect<boolean, StorageError>;
  readonly link: (input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly requirement: string;
    readonly account: string;
    readonly subject: string;
  }) => Effect.Effect<
    AccountCheckWarning | undefined,
    StorageError | AccountCheckRefused | AccountConnectionRefused
  >;
}

export const makeAgentAccounts = (options: {
  readonly sql: SqlClient.SqlClient;
  readonly broker: Broker;
  readonly host: Effect.Effect<AppsHost, unknown>;
  readonly links: PagesLinks;
  readonly checkSaved: CheckSaved;
}): AgentAccounts => {
  const { sql } = options;
  return {
    links: ({ app, owner, requirement }) =>
      sql`select l.name as requirement, l.account, l.created_at as "createdAt",
        c.health, c.health_kind as kind, c.health_message as message
      from apps_host_account_links l
      left join apps_host_account_checks c on c.app = l.app and c.account = l.account
      where l.app = ${app} and l.state = 'linked'
        and l.owner_kind = ${owner.kind}
        and ${owner.kind === "user" ? sql`l.user_id = ${owner.userId}` : sql`l.user_id is null`}
        and ${requirement === undefined ? sql`true` : sql`l.name = ${requirement}`}
      order by l.name, l.created_at, l.account`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Row))),
        Effect.map((rows) =>
          rows.map((row): AgentLink => ({
            requirement: row.requirement,
            account: row.account,
            createdAt: row.createdAt,
            ...(row.health === "failed" && row.kind !== null
              ? { check: { kind: row.kind, message: row.message } }
              : {}),
          })),
        ),
        Effect.mapError(() => new StorageError()),
      ),
    unlink: ({ app, owner, requirement, account }) =>
      Effect.gen(function* () {
        const unlinking = yield* options.broker.unlink(app, {
          name: requirement,
          owner,
          accountId: account,
        });
        if (unlinking)
          yield* Effect.flatMap(options.host, (host) => host.events(app)).pipe(
            Effect.catch((error) =>
              Effect.logWarning("The app host could not be woken for an unlink hook", {
                app,
                reason: String(error),
              }),
            ),
          );
        return unlinking;
      }).pipe(Effect.mapError(() => new StorageError())),
    link: (input) =>
      Effect.gen(function* () {
        const warning = yield* options.checkSaved(input);
        yield* options.links
          .linkExisting(input)
          .pipe(
            Effect.mapError((error) =>
              typeof error === "object" &&
              error !== null &&
              (error as { readonly _tag?: unknown })._tag === "AccountConnectionRefused"
                ? (error as AccountConnectionRefused)
                : new StorageError(),
            ),
          );
        return warning;
      }),
  };
};

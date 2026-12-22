import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import {
  StorageError,
  type App,
  type AppId,
  type Executor,
  type OwnerId,
} from "@executor-js/sdk/core";
import type { CallerIdentity } from "../../../apps-next/src/contract.ts";
import { activeDescription } from "./accounts.ts";
import { parseUrl } from "@executor-js/utils/url";

export type StartConnection = (input: {
  readonly app: { readonly id: AppId; readonly owner: OwnerId };
  readonly requirement: string;
  readonly scope: "user" | "app";
  readonly caller: string;
}) => Effect.Effect<{ readonly connection: string; readonly url: string }, unknown>;

export type MayManage = (
  app: { readonly id: AppId; readonly owner: OwnerId },
  caller: CallerIdentity,
) => Effect.Effect<boolean, unknown>;

export type ConnectionToken = (connection: string, token: string) => Effect.Effect<boolean>;

export const LINK_RETURN_LIFETIME = "1 hour";
export const STARTS_PER_HOUR = 20;

const refusal = (status: number, message: string) =>
  HttpServerResponse.text(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

export const recordStart = (
  sql: SqlClient.SqlClient,
  input: { readonly connection: string; readonly app: string; readonly startedBy: string },
) =>
  sql`insert into apps_host_connection_starts (connection, app, started_by)
    values (${input.connection}, ${input.app}, ${input.startedBy})`.pipe(
    Effect.mapError(() => new StorageError()),
  );

export const startsLastHour = (sql: SqlClient.SqlClient, app: string, startedBy: string) =>
  Effect.map(
    sql`select count(*) as n from apps_host_connection_starts
      where app = ${app} and started_by = ${startedBy}
      and created_at > now() - ${LINK_RETURN_LIFETIME}::interval`,
    (rows) => Number(rows[0]?.["n"] ?? 0),
  ).pipe(Effect.mapError(() => new StorageError()));

export const makeAccountLink = (options: {
  readonly sql: SqlClient.SqlClient;
  readonly executor: Executor;
  readonly appUrl: (app: App) => Effect.Effect<string>;
  readonly startConnection: StartConnection;
  readonly mayManage: MayManage;
  readonly connectionToken: ConnectionToken;
  readonly owners?: ReadonlyArray<string> | undefined;
}) => {
  const { sql } = options;
  const owned =
    options.owners === undefined
      ? sql``
      : sql` and app in (select id from executor_apps where owner in ${sql.in(options.owners)})`;

  const start = (input: {
    readonly app: string;
    readonly caller: CallerIdentity;
    readonly url: URL;
  }) =>
    Effect.gen(function* () {
      const name = input.url.searchParams.get("name") ?? "";
      const app = yield* options.executor.apps.get({ app: input.app as AppId });
      const description = yield* activeDescription(sql, app.id);
      const declaration = description?.accounts.find((account) => account.name === name);
      if (declaration === undefined)
        return refusal(404, `This app declares no account named "${name}".`);
      const target = { id: app.id, owner: app.owner };
      if (declaration.owner === "app" && !(yield* options.mayManage(target, input.caller)))
        return refusal(
          403,
          `Only someone who manages this app can link "${name}", which the app uses for everyone.`,
        );
      const origin = new URL(yield* options.appUrl(app)).origin;
      const asked = input.url.searchParams.get("return") ?? "/";
      const back =
        asked.startsWith("/") && !asked.startsWith("//") && !asked.includes("\\")
          ? parseUrl(asked, `${origin}/`)
          : null;
      if (back === null || back.origin !== origin || back.pathname.startsWith("/_executor/"))
        return refusal(
          400,
          "The return address must be a path on this app's own address, outside /_executor/.",
        );
      if ((yield* startsLastHour(sql, app.id, input.caller.user.id)) >= STARTS_PER_HOUR)
        return refusal(429, "Too many account links have been started for this app.");
      const started = yield* options.startConnection({
        app: target,
        requirement: name,
        scope: declaration.owner,
        caller: input.caller.user.id,
      });
      yield* recordStart(sql, {
        connection: started.connection,
        app: app.id,
        startedBy: input.caller.user.id,
      });
      yield* sql`delete from apps_host_link_returns
        where created_at < now() - ${LINK_RETURN_LIFETIME}::interval${owned}`;
      yield* sql`insert into apps_host_link_returns (connection, app, return_to)
        values (${started.connection}, ${app.id}, ${back.href})`;
      return HttpServerResponse.redirect(started.url, {
        status: 303,
        headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
      });
    }).pipe(Effect.mapError(() => new StorageError()));

  const startOf = (connection: string) =>
    Effect.map(
      sql`select s.app, a.owner, s.started_by from apps_host_connection_starts s
        join executor_apps a on a.id = s.app where s.connection = ${connection}`,
      (rows) =>
        rows[0] === undefined
          ? undefined
          : {
              app: {
                id: String(rows[0]["app"]) as AppId,
                owner: String(rows[0]["owner"]) as OwnerId,
              },
              startedBy: String(rows[0]["started_by"]),
            },
    ).pipe(Effect.mapError(() => new StorageError()));

  const returnOf = (connection: string, token: string) =>
    Effect.gen(function* () {
      if (!(yield* options.connectionToken(connection, token))) return null;
      const rows = yield* sql`delete from apps_host_link_returns
        where connection = ${connection}
        and created_at > now() - ${LINK_RETURN_LIFETIME}::interval
        returning return_to`;
      return rows[0] === undefined ? null : String(rows[0]["return_to"]);
    }).pipe(Effect.mapError(() => new StorageError()));

  return { start, startOf, returnOf };
};

export type AccountLink = ReturnType<typeof makeAccountLink>;

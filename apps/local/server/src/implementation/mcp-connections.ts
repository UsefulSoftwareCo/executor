import {
  Connection,
  ConnectionAccessInvalid,
  ConnectionIdTaken,
  ConnectionNotFound,
  type ConnectionApp,
} from "@executor-js/mcp-auth/connections";
import { mcpResource } from "@executor-js/mcp-auth";
import { NewFormatAppAccounts, hasDeclaredAccounts, type Executor } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { DashboardApi } from "../contracts/dashboard.ts";
import { AuthStorageError } from "../contracts/auth.ts";
import type { LocalMcpOAuth } from "./mcp-oauth.ts";
import type { SqlClient } from "effect/sql";
import { linkedAccounts } from "./app-accounts.ts";
import { newFormatLinks } from "./new-format-app-accounts.ts";
import { appsHostAppView, appsHostPlane } from "@executor-js/apps-host";

const resolveApp = (sql: SqlClient.SqlClient, executor: Executor, input: ConnectionApp) =>
  Effect.gen(function* () {
    const invalid = (reason: ConnectionAccessInvalid["reason"]) =>
      new ConnectionAccessInvalid({ app: input.app, reason });
    const view = appsHostPlane(executor) === undefined ? executor : appsHostAppView(executor);
    const app = yield* view.apps
      .get({ app: input.app })
      .pipe(Effect.catchTag("AppNotFound", () => Effect.fail(invalid("app"))));
    if (hasDeclaredAccounts(app)) {
      if (!input.runsAs.some((target) => target.kind !== "app")) return input;
      const pinned = new Set(
        (yield* newFormatLinks(executor, app.id, "user").pipe(
          Effect.catchTag("StorageError", () =>
            Effect.fail(new NewFormatAppAccounts({ app: app.id })),
          ),
        )).map((link) => link.account.id as string),
      );
      yield* Effect.forEach(input.runsAs, (target) =>
        target.kind === "account" && !pinned.has(target.id)
          ? Effect.fail(invalid("account"))
          : Effect.void,
      );
      return input;
    }
    const needsAccount = Object.values(app.requirements.accounts).some(
      (requirement) => requirement.scope === "user" && requirement.cardinality === "one",
    );
    const linked = new Set(
      (yield* linkedAccounts(sql, executor, app)).map((account) => account.id),
    );
    yield* Effect.forEach(input.runsAs, (target) =>
      Effect.gen(function* () {
        if (target.kind === "app") {
          if (needsAccount) return yield* invalid("target");
          return;
        }
        if (!linked.has(target.id)) return yield* invalid("account");
      }),
    );
    return input;
  });

export const localMcpConnectionHandlers = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  oauth: LocalMcpOAuth,
) =>
  HttpApiBuilder.group(DashboardApi, "mcpConnections", (handlers) => {
    const view = (value: unknown) =>
      Schema.decodeUnknownEffect(Connection)(value).pipe(
        Effect.mapError(() => new AuthStorageError()),
        Effect.map((connection) => ({
          ...connection,
          url: mcpResource(oauth.origin, { mode: "model", connection: connection.id }),
        })),
      );
    const list = oauth.connections.list.pipe(
      Effect.mapError(() => new AuthStorageError()),
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(Schema.Array(Connection))(value).pipe(
          Effect.mapError(() => new AuthStorageError()),
        ),
      ),
    );
    const resolve = (apps: readonly ConnectionApp[]) =>
      Effect.forEach(apps, (app) => resolveApp(sql, executor, app)).pipe(
        Effect.map((resolved) => ({ apps: resolved })),
      );
    return handlers
      .handle("list", () =>
        list.pipe(
          Effect.map((connections) =>
            connections.map((connection) => ({
              ...connection,
              url: mcpResource(oauth.origin, { mode: "model", connection: connection.id }),
            })),
          ),
        ),
      )
      .handle("get", ({ params }) =>
        oauth.connections.get(params.connection).pipe(
          Effect.mapError((status) =>
            status === 404
              ? new ConnectionNotFound({ connection: params.connection })
              : new AuthStorageError(),
          ),
          Effect.flatMap(view),
        ),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const policy = yield* resolve(payload.apps);
          const saved = yield* oauth.connections
            .create({
              id: payload.id,
              name: payload.name,
              policy,
              ...(payload.toolMode === undefined ? {} : { toolMode: payload.toolMode }),
            })
            .pipe(
              Effect.mapError((status) =>
                status === 409
                  ? new ConnectionIdTaken({ connection: payload.id })
                  : new AuthStorageError(),
              ),
            );
          return yield* view(saved);
        }),
      )
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          if (!(yield* list).some((connection) => connection.id === params.connection))
            return yield* new ConnectionNotFound({ connection: params.connection });
          const policy = yield* resolve(payload.apps);
          const saved = yield* oauth.connections
            .update({
              id: params.connection,
              name: payload.name,
              policy,
              ...(payload.toolMode === undefined ? {} : { toolMode: payload.toolMode }),
            })
            .pipe(
              Effect.mapError((status) =>
                status === 404
                  ? new ConnectionNotFound({ connection: params.connection })
                  : new AuthStorageError(),
              ),
            );
          return yield* view(saved);
        }),
      )
      .handle("revoke", ({ params }) =>
        oauth.connections.revoke(params.connection).pipe(
          Effect.asVoid,
          Effect.mapError((status) =>
            status === 404
              ? new ConnectionNotFound({ connection: params.connection })
              : new AuthStorageError(),
          ),
        ),
      );
  });

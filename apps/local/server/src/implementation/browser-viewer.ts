import type { SqlClient } from "effect/sql";
import { linkedAccountsOf } from "./app-accounts.ts";
import {
  viewerProfile,
  viewerRequest,
  BrowserViewerAction,
  AppId,
  isDeployed,
  isNewFormat,
  type Executor,
} from "@executor-js/sdk/core";
import type { ManagedBrowser } from "@executor-js/sdk/node";
import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ServerConfig } from "../contracts/config.ts";
import { sessionCookie, type LocalAuth } from "./auth.ts";
import { browserOnly } from "./dashboard.ts";
import { localOwner } from "./owners.ts";

const empty = (status: number) =>
  HttpServerResponse.empty({ status, headers: { "cache-control": "no-store" } });
export const browserViewer = (
  config: ServerConfig,
  auth: LocalAuth,
  executor: Executor,
  browser: ManagedBrowser | undefined,
  sql: SqlClient.SqlClient,
) =>
  Effect.gen(function* () {
    yield* browserOnly(config, auth);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const cookie = request.cookies[sessionCookie(config)];
    if (!cookie || request.headers["x-executor-viewer"] !== "1") return empty(403);
    if (!browser) return empty(404);
    const { app, action } = yield* HttpRouter.schemaPathParams(
      Schema.Struct({
        app: AppId,
        action: BrowserViewerAction,
      }),
    );
    const target = yield* executor.apps.get({ app, owner: localOwner });
    if (!isDeployed(target) || isNewFormat(target)) return empty(404);
    const profile = request.headers["x-executor-profile"];
    const links = profile
      ? (yield* linkedAccountsOf(sql, executor, target, null)).map(({ requirement, account }) => ({
          requirement,
          id: account.id,
          provider: account.provider,
        }))
      : [];
    const selected = viewerProfile(app, target.requirements.accounts, profile, links);
    if (!selected) return empty(403);
    return yield* viewerRequest(
      browser,
      { organization: "local", app, ...selected },
      action,
      cookie,
      request,
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        empty(
          error._tag === "DashboardUnauthorized"
            ? 401
            : error._tag === "AuthStorageError"
              ? 503
              : 403,
        ),
      ),
    ),
  );

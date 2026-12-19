import type { SqlClient } from "effect/sql";
import { appAccountLinks } from "./app-accounts.ts";
import { createHmac } from "node:crypto";
import {
  browserSite,
  isBrowserProfile,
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
        action: Schema.Literals([
          "profiles",
          "open",
          "frame",
          "input",
          "stream",
          "signal",
          "close",
        ]),
      }),
    );
    const target = yield* executor.apps.get({ app, owner: localOwner });
    if (!isDeployed(target) || isNewFormat(target)) return empty(404);
    const profile = request.headers["x-executor-profile"];
    const requirements = target.requirements.accounts;
    const shared = Object.values(requirements).some(
      (r) => r.scope === "app" && r.cardinality === "many" && isBrowserProfile(app, r.definition),
    );
    const profiles = shared
      ? (yield* appAccountLinks(sql, executor, target, "app")).flatMap(
          ({ requirement, account }) => {
            const r = requirements[requirement];
            return r &&
              r.scope === "app" &&
              r.cardinality === "many" &&
              isBrowserProfile(app, r.definition) &&
              r.provider === account.provider
              ? [{ id: account.id, label: account.label, site: browserSite(r.definition) }]
              : [];
          },
        )
      : [];
    if (action === "profiles")
      return HttpServerResponse.jsonUnsafe(
        { shared, profiles: profiles.map(({ id, label }) => ({ id, label })) },
        { headers: { "cache-control": "no-store" } },
      );
    const selected = profiles.find((p) => p.id === profile);
    if ((shared || profile !== undefined) && !selected) return empty(403);
    const size = Number(request.headers["content-length"]);
    if (!Number.isInteger(size) || size < 1 || size > 131072) return empty(413);
    const body = yield* request.text;
    const owner = createHmac("sha256", browser.secret)
      .update(JSON.stringify([app, cookie]))
      .digest("hex");
    return yield* Effect.tryPromise((signal) =>
      forward(browser, app, action, body, owner, signal, profile, selected?.site),
    ).pipe(Effect.catch(() => Effect.succeed(empty(502))));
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

const forward = async (
  browser: ManagedBrowser,
  app: string,
  action: string,
  body: string,
  owner: string,
  signal: AbortSignal,
  profile?: string,
  site?: string,
) => {
  const response = await fetch(new URL("/viewer", browser.url), {
    method: "POST",
    redirect: "error",
    body,
    signal: action === "stream" ? signal : AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    headers: {
      "content-type": "application/json",
      "x-executor-browser-secret": browser.secret,
      "x-executor-app-id": app,
      ...(site ? { "x-executor-browser-site": site, "x-executor-organization": "local" } : {}),
      ...(profile ? { "x-executor-browser-profile": profile } : {}),
      "x-executor-viewer-owner": owner,
      "x-executor-viewer-action": action,
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    return empty(response.status);
  }
  if (action === "stream" && response.headers.get("content-type") === "application/x-ndjson")
    return HttpServerResponse.fromWeb(
      new Response(response.body, {
        headers: {
          "content-type": "application/x-ndjson",
          "cache-control": "no-store, no-transform",
          "x-content-type-options": "nosniff",
        },
      }),
    );
  return HttpServerResponse.text(await response.text(), {
    contentType: "application/json",
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
};

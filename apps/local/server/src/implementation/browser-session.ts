import { Context, Effect } from "effect";
import type { ServerConfig } from "../contracts/config.ts";
import { DashboardForbidden, DashboardUnauthorized } from "../contracts/dashboard.ts";
import { localRequest, requestOrigin, sessionCookie, type LocalAuth } from "./auth.ts";

export const DashboardAccessState = Context.Reference<
  { readonly bearer: boolean; readonly session: boolean } | undefined
>("local/DashboardAccess", { defaultValue: () => undefined });

export const browserOnly = (config: ServerConfig, auth: LocalAuth) =>
  Effect.gen(function* () {
    const request = yield* localRequest(config.port, config.browserOrigin).pipe(
      Effect.mapError(() => new DashboardForbidden()),
    );
    if (
      request.headers.authorization !== undefined ||
      (request.method === "POST" && request.headers.origin !== requestOrigin(config, request))
    )
      return yield* new DashboardForbidden();
    const known = yield* DashboardAccessState;
    const valid =
      known === undefined
        ? yield* auth.valid(request.cookies[sessionCookie(config)])
        : known.session;
    if (!valid) return yield* new DashboardUnauthorized();
  });

export const hasBrowserSession = (config: ServerConfig, auth: LocalAuth) =>
  browserOnly(config, auth).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

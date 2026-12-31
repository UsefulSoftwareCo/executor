import { Context, Effect } from "effect";
import type { ServerConfig } from "../contracts/config.ts";
import { DashboardForbidden, DashboardUnauthorized } from "../contracts/dashboard.ts";
import {
  localRequest,
  personCookie,
  requestOrigin,
  sessionCookie,
  type LocalAuth,
} from "./auth.ts";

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

export const pairedByPerson = (config: ServerConfig, auth: LocalAuth) =>
  localRequest(config.port, config.browserOrigin).pipe(
    Effect.flatMap(({ cookies }) =>
      auth.person(cookies[sessionCookie(config)], cookies[personCookie(config)]),
    ),
    Effect.catchTag("AuthForbidden", () => Effect.succeed(false)),
  );

export const personOnly = (config: ServerConfig, auth: LocalAuth) =>
  browserOnly(config, auth).pipe(
    Effect.andThen(pairedByPerson(config, auth)),
    Effect.filterOrFail(
      (person) => person,
      () => new DashboardForbidden(),
    ),
    Effect.asVoid,
  );

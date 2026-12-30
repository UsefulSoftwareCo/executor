import { Effect, Option, Schema } from "effect";
import { HttpServerError, HttpServerRequest, type HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import {
  FindConnectionOAuth,
  NamedOrganizationsList,
  isNamedOrganization,
  isNamedOwner,
  type NamedOrganizations,
} from "@executor-js/sdk/core";
import { AppSignInId } from "apps/ui/auth/contracts";
import { HostedExecutor } from "@executor-js/hosted-server";
import { OrganizationReference } from "@executor-js/hosted-server/organization";
import { BearerAuthentication, SessionAuthentication } from "@executor-js/hosted-server/auth";
import { HostedAppSessions } from "@executor-js/hosted-server/app-ui";
import { currentAppsPlatformRole, forwardToTwin } from "./organization-route.ts";
import {
  bodyTooLargeIn,
  requestBodyLimits,
  requestTooLarge,
} from "@executor-js/utils/request-body";
import { peekTextWithin } from "../implementation/request-body.ts";

export const oauthCallbackResolvePath = "/api/oauth/callback/resolve";

type WithSql = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
) => Effect.Effect<A, unknown, never>;

type Decision<R> = (named: NamedOrganizations) => Effect.Effect<boolean, unknown, R>;

export const forwardWhenNamed =
  <R>(decide: Decision<R>) =>
  <E, RT>(today: Effect.Effect<HttpServerResponse.HttpServerResponse, E, RT>) =>
    Effect.gen(function* () {
      const forward = yield* Effect.gen(function* () {
        const named = yield* NamedOrganizationsList;
        if (named.kind === "everyone" || (yield* currentAppsPlatformRole) === "twin") return false;
        return yield* decide(named);
      }).pipe(
        Effect.catchCause((cause) =>
          bodyTooLargeIn(cause)
            ? Effect.succeed<boolean | "too-large">("too-large")
            : Effect.logError(
                "A named-organisation forward decision failed, so today's code answers the request",
                cause,
              ).pipe(
                Effect.annotateLogs("executor.apps_platform.build", "decision-failed"),
                Effect.as(false),
              ),
        ),
      );
      if (forward === "too-large") return requestTooLarge(requestBodyLimits.auth);
      return forward ? yield* forwardToTwin("api") : yield* today;
    });

const request = HttpServerRequest.HttpServerRequest;

const unreadBody = peekTextWithin(requestBodyLimits.auth);

const jsonBody = <A, I>(schema: Schema.Codec<A, I>) =>
  Effect.map(unreadBody, (text) =>
    Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text)),
  );

const pathOf = Effect.map(request, (incoming) => new URL(incoming.url, "https://api.internal"));

const ownersOf = (
  withSql: WithSql,
  query: (
    sql: SqlClient.SqlClient,
  ) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, unknown>,
) =>
  withSql(
    Effect.flatMap(SqlClient.SqlClient, (sql) =>
      Effect.map(query(sql), (rows) => rows.map((row) => String(row["owner"]))),
    ),
  );

const callerNamed = (withSql: WithSql, named: NamedOrganizations) =>
  Effect.gen(function* () {
    const incoming = yield* request;
    const principal = yield* Effect.flatMap(SessionAuthentication, (session) =>
      session.current(new Headers(incoming.headers)),
    );
    if (principal === null) return false;
    const rows = yield* withSql(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{
            readonly active: string | null;
          }>`select "activeOrganizationId" as active from session where id = ${principal.sessionId}`,
      ),
    );
    const active = rows[0]?.active;
    return typeof active === "string" && isNamedOrganization(named, active);
  });

const actingOrganization = Effect.map(request, (incoming) => {
  const header = incoming.headers["x-executor-organization"];
  return typeof header === "string" && header !== "" ? header : undefined;
});

const actingForNamed = (withSql: WithSql, named: NamedOrganizations, organization: string) =>
  Effect.gen(function* () {
    if (named.kind !== "named" || !isNamedOrganization(named, organization)) return false;
    const incoming = yield* request;
    const principal = yield* Effect.flatMap(SessionAuthentication, (session) =>
      session.current(new Headers(incoming.headers)),
    );
    if (principal === null) return false;
    const rows = yield* withSql(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`select 1 from member
          where "userId" = ${principal.userId} and "organizationId" = ${organization}`,
      ),
    );
    return rows.length > 0;
  });

const actingNamed = (withSql: WithSql, named: NamedOrganizations) =>
  Effect.flatMap(actingOrganization, (organization) =>
    organization === undefined
      ? Effect.succeed(false)
      : actingForNamed(withSql, named, organization),
  );

const dashboardRoute =
  /^\/dashboard\/api\/apps-host\/(apps|connections|accounts|members|icons)\/([^/]+)/u;

const EndLinksBody = Schema.Struct({ owner: Schema.String });

export const appsHostDashboardDecision =
  (withSql: WithSql): Decision<HttpServerRequest.HttpServerRequest | SessionAuthentication> =>
  (named) =>
    Effect.gen(function* () {
      const match = dashboardRoute.exec((yield* pathOf).pathname);
      if (match === null) return yield* actingNamed(withSql, named);
      const id = decodeURIComponent(match[2] ?? "");
      const owners =
        match[1] === "apps"
          ? yield* ownersOf(withSql, (sql) => sql`select owner from executor_apps where id = ${id}`)
          : match[1] === "connections"
            ? yield* ownersOf(
                withSql,
                (sql) => sql`select a.owner from apps_host_connection_starts s
                  join executor_apps a on a.id = s.app where s.connection = ${id}`,
              )
            : match[1] === "accounts"
              ? yield* ownersOf(
                  withSql,
                  (sql) => sql`select owner from executor_accounts where id = ${id}`,
                )
              : match[1] === "icons"
                ? yield* ownersOf(
                    withSql,
                    (sql) => sql`select d.owner from apps_host_icons i
                      join apps_host_deployments d on d.id = i.deployment where i.hash = ${id}`,
                  )
                : yield* Effect.map(jsonBody(EndLinksBody), (body) =>
                    body === undefined ? [] : [body.owner],
                  );
      if (owners.length === 0) return yield* actingNamed(withSql, named);
      return owners.some((owner) => isNamedOwner(named, owner));
    });

const organizationPath = /^\/api\/organizations\/([^/]+)\//u;

export const organizationPathDecision =
  (
    withSql: WithSql,
  ): Decision<HttpServerRequest.HttpServerRequest | SessionAuthentication | BearerAuthentication> =>
  (named) =>
    Effect.gen(function* () {
      const match = organizationPath.exec((yield* pathOf).pathname);
      if (match === null) return false;
      const reference = decodeURIComponent(match[1] ?? "");
      const rows = yield* withSql(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) =>
            sql<{
              readonly id: string;
            }>`select id from "organization" where id = ${reference} or slug = ${reference} limit 1`,
        ),
      );
      const organization = rows[0]?.id;
      if (organization === undefined || !isNamedOrganization(named, organization)) return false;
      const headers = new Headers((yield* request).headers);
      if (headers.has("authorization")) {
        const reference = Schema.decodeUnknownOption(OrganizationReference)(organization);
        if (Option.isNone(reference)) return false;
        const bearer = yield* BearerAuthentication;
        return yield* bearer.authenticate(headers, reference.value).pipe(
          Effect.map((access) => access.access.organization === organization),
          Effect.orElseSucceed(() => false),
        );
      }
      const principal = yield* Effect.flatMap(SessionAuthentication, (session) =>
        session.current(headers),
      );
      if (principal === null) return false;
      const membership = yield* withSql(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`select 1 from member
            where "userId" = ${principal.userId} and "organizationId" = ${organization}`,
        ),
      );
      return membership.length > 0;
    });

const eventRelayRoute = /^\/api\/events\/relay\/([^/]+)/u;

export const eventRelayDecision =
  (withSql: WithSql): Decision<HttpServerRequest.HttpServerRequest> =>
  (named) =>
    Effect.gen(function* () {
      const match = eventRelayRoute.exec((yield* pathOf).pathname);
      if (match === null) return false;
      const id = decodeURIComponent(match[1] ?? "");
      const owners = yield* ownersOf(
        withSql,
        (sql) => sql`select owner from executor_event_subscriptions where id = ${id}`,
      );
      return owners.some((owner) => isNamedOwner(named, owner));
    });

export const notFoundHere = Effect.gen(function* () {
  return yield* new HttpServerError.HttpServerError({
    reason: new HttpServerError.RouteNotFound({ request: yield* request }),
  });
});

export const callbackResolveDecision: Decision<
  HttpServerRequest.HttpServerRequest | HostedExecutor
> = (named) =>
  Effect.gen(function* () {
    const body = yield* jsonBody(FindConnectionOAuth);
    if (body === undefined) return false;
    const executor = yield* Effect.flatten(HostedExecutor);
    const found = yield* executor.accountConnections.findOAuth(body);
    return isNamedOwner(named, found.owner);
  });

export const appAuthDecision: Decision<HttpServerRequest.HttpServerRequest | HostedAppSessions> = (
  named,
) =>
  Effect.gen(function* () {
    const attempt = Schema.decodeUnknownOption(AppSignInId)(
      (yield* pathOf).searchParams.get("request"),
    );
    if (Option.isNone(attempt)) return false;
    const sessions = yield* HostedAppSessions;
    const { target } = yield* sessions.pending(attempt.value);
    return isNamedOrganization(named, target.organization);
  });

const MembershipBody = Schema.Struct({ organizationId: Schema.optionalKey(Schema.String) });

export const authDecision =
  (withSql: WithSql): Decision<HttpServerRequest.HttpServerRequest | SessionAuthentication> =>
  (named) =>
    Effect.gen(function* () {
      const incoming = yield* request;
      const url = yield* pathOf;
      const path = url.pathname.replace(/^\/api\/auth/u, "");
      if (
        (path === "/organization/remove-member" || path === "/organization/leave") &&
        incoming.method === "POST"
      ) {
        const body = yield* jsonBody(MembershipBody);
        if (body?.organizationId !== undefined)
          return isNamedOrganization(named, body.organizationId);
        return yield* callerNamed(withSql, named);
      }
      return false;
    });

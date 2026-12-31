import { SqlClient } from "effect/sql";
import { GroupDatabase } from "./contracts/groups.ts";
import { CurrentUserId } from "./contracts/auth.ts";
import { OrganizationId } from "./contracts/organization.ts";
import { resourceAuthorityForApps } from "./implementation/resource-policy.ts";
import { AppId, StorageError, type App } from "@executor-js/sdk/core";
import type { AppCapabilities } from "@executor-js/app-management/contracts";
import { Context } from "effect";
import { permitsAction, permittedAppIds } from "@executor-js/authorization";
import { CurrentPolicy } from "./contracts/authorization.ts";
import { OrganizationForbidden } from "./contracts/organization.ts";
import { requireOrganizationAdmin } from "./implementation/access.ts";
import { HostedAppAccess } from "./contracts/app-management.ts";
import { withOrganizationRequest } from "./implementation/organization.ts";
import { AppIdentity, AppGitAccess, AppAccessDenied } from "@executor-js/app-management";
import { Effect, Layer, Option, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { HttpRouter } from "effect/http";
import type { SecurityAuditAction } from "./contracts/security-audit.ts";
import { audited } from "./implementation/security-audit.ts";
import { BearerAuthentication, SessionAuthentication } from "./contracts/auth.ts";
import { OrganizationTombstones } from "./contracts/organization-removal.ts";
import {
  OrganizationReference,
  CurrentOrganization,
  publishingScope,
} from "./contracts/organization.ts";

export const hostedAppCapabilities = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (apps: ReadonlyArray<App>, identity: Context.Service.Shape<typeof AppIdentity>) =>
    Effect.gen(function* () {
      if (apps.length === 0) return [];
      const organization = yield* Schema.decodeUnknownEffect(OrganizationId)(identity.scope).pipe(
        Effect.mapError(() => new StorageError()),
      );
      if (apps.some((app) => app.owner !== `organization:${organization}`))
        return yield* new AppAccessDenied({ reason: "forbidden" });
      const { access: found } = yield* resourceAuthorityForApps(
        organization,
        identity.actor,
        apps.map((app) => app.id),
      );
      const policies = new Map(found.map((access) => [access.app, access]));
      return yield* Effect.forEach(apps, (app) => {
        const access = policies.get(app.id);
        return access === undefined
          ? Effect.fail(new AppAccessDenied({ reason: "forbidden" }))
          : Effect.succeed({
              visible: access.canUse,
              manage: access.canManage,
              edit: access.canManage,
            } satisfies AppCapabilities);
      });
    }).pipe(
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.catchTag("OrganizationForbidden", () =>
        Effect.fail(new AppAccessDenied({ reason: "forbidden" })),
      ),
    );
});

const publishing: Readonly<
  Record<string, { readonly action: SecurityAuditAction; readonly target: string }>
> = {
  publish: { action: "app.publish", target: "app" },
  publishVersion: { action: "app.publish_version", target: "app" },
  unpublish: { action: "app.unpublish", target: "app" },
  claimPublisherDomain: { action: "publisher_domain.claim", target: "publisher_domain" },
  removePublisherDomain: { action: "publisher_domain.remove", target: "publisher_domain" },
};

const auditedPublishing =
  (endpoint: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const published = publishing[endpoint];
      if (published === undefined) return yield* effect;
      const route = yield* Effect.serviceOption(HttpRouter.RouteContext);
      const app = Option.flatMap(route, ({ params }) =>
        Schema.decodeUnknownOption(AppId)(params["app"]),
      ).pipe(Option.getOrUndefined);
      return yield* effect.pipe(
        audited(
          published.action,
          { kind: published.target, id: () => app },
          app === undefined ? undefined : { app },
        ),
      );
    });

export const hostedAppAccess = Layer.effect(
  HostedAppAccess,
  Effect.gen(function* () {
    const api = yield* BearerAuthentication;
    const auth = yield* SessionAuthentication;
    const tombstones = yield* OrganizationTombstones;
    return (response, { endpoint }) =>
      withOrganizationRequest(
        (namespace) =>
          Effect.gen(function* () {
            const access = yield* [
              "publish",
              "published",
              "unpublish",
              "claimPublisherDomain",
              "removePublisherDomain",
            ].includes(endpoint.identifier)
              ? requireOrganizationAdmin
              : CurrentOrganization;
            const policy = yield* CurrentPolicy;
            if (
              ["create", "copy", "published", "unpublish"].includes(endpoint.identifier) &&
              policy.tools.kind !== "all"
            )
              return yield* new OrganizationForbidden();
            return yield* response.pipe(
              Effect.provideService(AppIdentity, {
                owner: access.owner,
                readOwner: access.owner,
                scope: access.organization,
                namespace: yield* namespace,
                canWrite: permitsAction(policy, "manage"),
                canPublishVersions: access.role !== "member",
                actor: yield* CurrentUserId,
                protectedApps: [],
                appIds: permittedAppIds(policy),
              }),
            );
          }).pipe(auditedPublishing(endpoint.identifier)),
        endpoint.identifier === "list" || endpoint.identifier === "catalog"
          ? "discover"
          : endpoint.identifier === "authoring" ||
              endpoint.identifier === "source" ||
              endpoint.identifier === "sourceDisplay" ||
              endpoint.identifier === "sourceDisplayFile" ||
              endpoint.identifier === "history" ||
              endpoint.identifier === "published" ||
              endpoint.identifier === "publisher"
            ? "read"
            : "manage",
        { tools: true },
      ).pipe(
        Effect.provideService(SessionAuthentication, auth),
        Effect.provideService(BearerAuthentication, api),
        Effect.provideService(OrganizationTombstones, tombstones),
      );
  }),
);

export const hostedAppGitAccess = Layer.effect(
  AppGitAccess,
  Effect.gen(function* () {
    const api = yield* BearerAuthentication;
    return AppGitAccess.of({
      authenticate: (request, scope) =>
        Effect.gen(function* () {
          if (request.headers.origin !== undefined)
            return yield* new AppAccessDenied({ reason: "forbidden" });
          const authorization = request.headers.authorization;
          if (authorization === undefined)
            return yield* new AppAccessDenied({ reason: "authentication" });
          let token: string;
          if (authorization.startsWith("Basic ")) {
            const decoded = yield* Effect.fromResult(Base64.decodeString(authorization.slice(6)));
            const colon = decoded.indexOf(":");
            if (colon < 0) return yield* new AppAccessDenied({ reason: "authentication" });
            token = decoded.slice(colon + 1);
          } else if (authorization.startsWith("Bearer ")) token = authorization.slice(7);
          else return yield* new AppAccessDenied({ reason: "authentication" });
          const grant = yield* api.authenticate(
            new Headers({ authorization: `Bearer ${token}` }),
            yield* Schema.decodeUnknownEffect(OrganizationReference)(scope),
            { tools: true },
          );
          if (
            (grant.access.organization !== scope && grant.organizationSlug !== scope) ||
            !permitsAction(grant.policy, "read")
          )
            return yield* new AppAccessDenied({ reason: "forbidden" });
          return {
            owner: grant.access.owner,
            actor: grant.userId,
            readOwner: grant.access.owner,
            scope: grant.access.organization,
            namespace: publishingScope(grant.organizationSlug),
            canWrite: permitsAction(grant.policy, "manage"),
            canPublishVersions: grant.access.role !== "member",
            appIds: permittedAppIds(grant.policy),
            protectedApps: [],
          };
        }).pipe(
          Effect.catchTags({
            Unauthorized: () => Effect.fail(new AppAccessDenied({ reason: "authentication" })),
            OrganizationForbidden: () => Effect.fail(new AppAccessDenied({ reason: "forbidden" })),
            AuthenticationUnavailable: () => Effect.fail(new StorageError()),
          }),
          Effect.mapError((error) =>
            Schema.is(AppAccessDenied)(error) || Schema.is(StorageError)(error)
              ? error
              : new AppAccessDenied({ reason: "authentication" }),
          ),
        ),
    });
  }),
);

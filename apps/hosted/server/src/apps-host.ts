import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { AppId, CurrentActor, RequestInvalid } from "@executor-js/sdk/core";
import { RecordsAccessDenied } from "@executor-js/apps-host/contracts/records-api";
import { CurrentOrganization, OrganizationForbidden } from "./contracts/organization.ts";
import {
  AuthenticationUnavailable,
  BearerAuthentication,
  CurrentUserId,
  Forbidden,
  SessionAuthentication,
  Unauthorized,
} from "./contracts/auth.ts";
import { OrganizationTombstones } from "./contracts/organization-removal.ts";
import { withOrganizationRequest } from "./implementation/organization.ts";
import {
  requireCurrentAppAccess,
  resourceAuthorityForApps,
} from "./implementation/resource-policy.ts";

export { HostedAppsHostApi } from "./contracts/apps-host.ts";

const denied = () =>
  new RecordsAccessDenied({ message: "Your membership does not give you this app." });

const authority = (apps: ReadonlyArray<AppId>) =>
  Effect.gen(function* () {
    const organization = yield* CurrentOrganization;
    const user = yield* CurrentActor;
    return yield* resourceAuthorityForApps(organization.organization, user, apps);
  }).pipe(
    Effect.catchTags({
      OrganizationForbidden: () => Effect.fail(denied()),
      StorageError: () => Effect.fail(denied()),
    }),
  );

const sharedWith = (app: AppId) =>
  Effect.gen(function* () {
    const { actor, access } = yield* authority([app]);
    const found = access[0];
    if (found === undefined || !(found.canUse || found.canManage)) return yield* denied();
    return { user: actor.user, manage: found.canManage };
  });

export const hostedAppHostAccess = {
  readable: (app: AppId) => Effect.asVoid(sharedWith(app)),
  visible: (apps: ReadonlyArray<AppId>) =>
    apps.length === 0
      ? Effect.succeed(new Set<AppId>())
      : Effect.map(
          authority(apps),
          ({ access }) =>
            new Set(
              access.filter((found) => found.canUse || found.canManage).map((found) => found.app),
            ),
        ),
};

export const hostedRecordsReaders = {
  reader: (app: string) =>
    Effect.gen(function* () {
      const id = yield* Schema.decodeUnknownEffect(AppId)(app).pipe(
        Effect.mapError(() => denied()),
      );
      const { access } = yield* requireCurrentAppAccess(id, "read");
      return { user: (yield* CurrentUserId) ?? null, manage: access.canManage };
    }).pipe(
      Effect.catchTags({
        OrganizationForbidden: () => Effect.fail(denied()),
        StorageError: (error) => Effect.die(error),
      }),
    ),
};

export const hostedOrganizationRequests = HttpRouter.middleware<{
  provides: CurrentOrganization;
}>()(
  Effect.gen(function* () {
    const auth = yield* SessionAuthentication;
    const api = yield* BearerAuthentication;
    const tombstones = yield* OrganizationTombstones;
    return (httpEffect) =>
      withOrganizationRequest(() => httpEffect).pipe(
        Effect.catchIf(
          (
            error,
          ): error is
            | Unauthorized
            | Forbidden
            | OrganizationForbidden
            | AuthenticationUnavailable
            | RequestInvalid =>
            Schema.is(Unauthorized)(error) ||
            Schema.is(Forbidden)(error) ||
            Schema.is(OrganizationForbidden)(error) ||
            Schema.is(AuthenticationUnavailable)(error) ||
            Schema.is(RequestInvalid)(error),
          (error) =>
            Effect.succeed(
              HttpServerResponse.empty({
                status:
                  error._tag === "Unauthorized"
                    ? 401
                    : error._tag === "AuthenticationUnavailable"
                      ? 503
                      : error._tag === "RequestInvalid"
                        ? 400
                        : 403,
              }),
            ),
        ),
        Effect.provideService(SessionAuthentication, auth),
        Effect.provideService(BearerAuthentication, api),
        Effect.provideService(OrganizationTombstones, tombstones),
      );
  }),
);

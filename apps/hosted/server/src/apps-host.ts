import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { AppId, CurrentActor } from "@executor-js/sdk/core";
import { RecordsAccessDenied } from "@executor-js/apps-host/contracts/records-api";
import { CurrentOrganization, organizationRequestErrors } from "./contracts/organization.ts";
import { BearerAuthentication, CurrentUserId, SessionAuthentication } from "./contracts/auth.ts";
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

const organizationRequestError = Schema.is(Schema.Union(organizationRequestErrors));
const organizationRequestStatus = {
  Unauthorized: 401,
  Forbidden: 403,
  OrganizationForbidden: 403,
  AuthenticationUnavailable: 503,
  RequestInvalid: 400,
} as const;

export const hostedOrganizationRequests = HttpRouter.middleware<{
  provides: CurrentOrganization;
}>()(
  Effect.gen(function* () {
    const auth = yield* SessionAuthentication;
    const api = yield* BearerAuthentication;
    const tombstones = yield* OrganizationTombstones;
    return (httpEffect) =>
      withOrganizationRequest(() => httpEffect).pipe(
        Effect.catchIf(organizationRequestError, (error) =>
          Effect.succeed(
            HttpServerResponse.empty({ status: organizationRequestStatus[error._tag] }),
          ),
        ),
        Effect.provideService(SessionAuthentication, auth),
        Effect.provideService(BearerAuthentication, api),
        Effect.provideService(OrganizationTombstones, tombstones),
      );
  }),
);

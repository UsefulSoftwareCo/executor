import {
  audited,
  beginOrganizationRemoval,
  eraseHeldOrganization,
  heldOrganizations,
  holdOrganization,
  previewOrganizationRemoval,
  restoreOrganization,
  OrganizationId,
  type OrganizationRemovalUnavailable,
} from "@executor-js/hosted-server";
import { Context, Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HttpServerResponse } from "effect/http";
import {
  dispatchAcceptedRemoval,
  OrganizationRemovalStart,
} from "../infrastructure/organization-removal-workflow.ts";
import { OrganizationRemovalRecovery } from "../infrastructure/organization-removal-recovery.ts";
import { ExecutorCloudApi } from "../contracts/api.ts";

export class RemovedOrganizations extends Context.Service<
  RemovedOrganizations,
  (
    organizations: ReadonlyArray<OrganizationId>,
  ) => Effect.Effect<ReadonlySet<OrganizationId>, OrganizationRemovalUnavailable>
>()("cloud/RemovedOrganizations") {}

export const hideRemovedOrganizations = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.gen(function* () {
    if (response.status !== 200) return response;
    const removedAmong = yield* RemovedOrganizations;
    const entries = yield* Effect.tryPromise(() => HttpServerResponse.toWeb(response).json()).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
      ),
    );
    const listed = yield* Effect.forEach(entries, (entry) =>
      Schema.decodeUnknownEffect(OrganizationId)(entry.id).pipe(
        Effect.map((id) => ({ id, entry })),
      ),
    );
    const removed = yield* removedAmong(listed.map(({ id }) => id));
    const visible = listed.flatMap(({ id, entry }) => (removed.has(id) ? [] : [entry]));
    return yield* HttpServerResponse.json(visible, {
      headers: response.headers,
      cookies: response.cookies,
    });
  });

type Accepted = Effect.Success<typeof beginOrganizationRemoval>;

export const organizationRemovalHandlers = HttpApiBuilder.group(
  ExecutorCloudApi,
  "organizationRemoval",
  (handlers) =>
    Effect.gen(function* () {
      const start = yield* OrganizationRemovalStart;
      const recover = yield* OrganizationRemovalRecovery;
      const accepted = <E, R>(begin: Effect.Effect<Accepted, E, R>) =>
        Effect.gen(function* () {
          const { started, removal } = yield* begin;
          yield* dispatchAcceptedRemoval(start, recover, removal);
          return started;
        }).pipe(
          audited("organization.delete", {
            kind: "organization",
            id: (started) => started.organization,
          }),
        );
      return handlers
        .handle("preview", () => previewOrganizationRemoval)
        .handle("remove", () => accepted(beginOrganizationRemoval))
        .handle("hold", () => accepted(holdOrganization));
    }),
);

export const heldOrganizationHandlers = HttpApiBuilder.group(
  ExecutorCloudApi,
  "heldOrganizations",
  (handlers) =>
    Effect.gen(function* () {
      const start = yield* OrganizationRemovalStart;
      const recover = yield* OrganizationRemovalRecovery;
      return handlers
        .handle("list", () => heldOrganizations)
        .handle("restore", ({ params, query }) =>
          restoreOrganization(params.organization, query.deletion).pipe(
            audited("organization.restore", {
              kind: "organization",
              id: (restored) => restored.organization,
            }),
          ),
        )
        .handle("erase", ({ params, query }) =>
          Effect.gen(function* () {
            const removal = yield* eraseHeldOrganization(params.organization, query.deletion);
            yield* dispatchAcceptedRemoval(start, recover, removal);
            return { organization: removal.organization };
          }).pipe(
            audited("organization.erase", {
              kind: "organization",
              id: (erased) => erased.organization,
            }),
          ),
        );
    }),
);

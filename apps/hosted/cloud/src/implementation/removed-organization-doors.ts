import { HostedAppSessions } from "@executor-js/hosted-server/app-ui";
import type { OrganizationId } from "@executor-js/hosted-server/organization";
import { UiFailed, UiForbidden } from "apps/ui/contracts";
import { Effect, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { replayedDelivery, type WebhookOverflowStorage } from "./webhook-overflow.ts";

type WithSql = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
) => Effect.Effect<A, unknown, never>;

const ownerPrefix = "organization:";
const checkLimit = "250 millis";

const Subscription = Schema.Struct({ subscriptionId: Schema.String });

export const refusingRemovedOrganization =
  (withSql: WithSql, subscriptions: "executor_webhooks" | "executor_event_subscriptions") =>
  <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const { subscriptionId } = yield* HttpRouter.schemaPathParams(Subscription).pipe(
        Effect.orDie,
      );
      const removed = yield* withSql(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`select 1 from ${sql(subscriptions)} s
            join hosted_organization_removal r on r.organization_id = substr(s.owner, ${ownerPrefix.length + 1})
            where s.id = ${subscriptionId} and starts_with(s.owner, ${ownerPrefix})`,
        ),
      ).pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.timeout(checkLimit),
        Effect.catch(() => Effect.succeed(undefined)),
        Effect.catchDefect(() => Effect.succeed(undefined)),
      );
      if (removed === true) {
        yield* Effect.annotateCurrentSpan("executor.webhook.refusal", "organization-removed");
        return HttpServerResponse.empty({ status: 410 });
      }
      if (removed === undefined)
        yield* Effect.annotateCurrentSpan("executor.webhook.removal_check", "unread");
      return yield* handler;
    });

export const replayedToExisting =
  <RS>(withSql: WithSql, storage: Pick<WebhookOverflowStorage<RS>, "open">) =>
  <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    replayedDelivery(storage)(refusingRemovedOrganization(withSql, "executor_webhooks")(handler));

export const refusingRemovedAddresses = (
  sessions: HostedAppSessions["Service"],
  removed: (organization: OrganizationId) => Effect.Effect<boolean, unknown>,
) =>
  HostedAppSessions.of({
    ...sessions,
    organization: (find) =>
      Effect.gen(function* () {
        const found = yield* sessions.organization(find);
        const gone = yield* removed(found.id).pipe(
          Effect.mapError(() => new UiFailed({ reason: "unavailable" })),
        );
        return gone ? yield* new UiForbidden() : found;
      }),
  });

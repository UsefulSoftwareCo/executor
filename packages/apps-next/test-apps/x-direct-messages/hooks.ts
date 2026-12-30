import { Accounts, App } from "apps";
import { Cause, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { accounts } from "./accounts.ts";
import { setArrival } from "./arrival.ts";
import { saveMember } from "./cache.ts";
import { webhookPath } from "./webhook.ts";
import {
  createWebhook,
  directMessageEvents,
  me,
  subscribe,
  unsubscribe,
  webhooks,
} from "./x-api.ts";

export const webhookUrl = Effect.map(App.url, (base) => `${base}${webhookPath}`);

export const ensureWebhook = (url: string) =>
  Effect.gen(function* () {
    const xApp = yield* accounts.app.xApp;
    const existing = (yield* webhooks(xApp)).find((hook) => hook.url === url);
    return existing?.id ?? (yield* createWebhook(xApp, url)).id;
  });

const subscribeMember = (event: Accounts.HookEvent) =>
  Effect.gen(function* () {
    const ownerId = event.account.userId;
    if (ownerId === undefined) return;
    const url = yield* webhookUrl;
    yield* setArrival(ownerId, "waiting", "Setting up X's delivery.", url);
    const xUserId = event.account.externalId ?? (yield* me(event.account)).id;
    yield* saveMember(ownerId, xUserId, null);
    const sql = yield* SqlClient.SqlClient;
    const held = new Set(
      (yield* sql<{
        event_type: string;
      }>`SELECT event_type FROM subscriptions WHERE owner_id = ${ownerId}`).map(
        (row) => row.event_type,
      ),
    );
    if (directMessageEvents.every((eventType) => held.has(eventType)))
      return { ownerId, mode: "webhook" as const, reason: null };
    const registered = yield* Effect.gen(function* () {
      const webhookId = yield* ensureWebhook(url);
      for (const eventType of directMessageEvents) {
        if (held.has(eventType)) continue;
        const subscription = yield* subscribe(event.account, { webhookId, xUserId, eventType });
        yield* sql`INSERT INTO subscriptions (owner_id, event_type, subscription_id, webhook_id)
                   VALUES (${ownerId}, ${eventType}, ${subscription.subscription_id}, ${webhookId})`;
      }
    }).pipe(
      Effect.as({ mode: "webhook" as const, reason: null }),
      Effect.catchTag("XApiError", (refused) =>
        refused.code === "CrcValidationFailed"
          ? Effect.succeed({
              mode: "polling" as const,
              reason: `X could not reach this app's webhook (${refused.operation}: ${refused.message}), so it reads new ones every minute and asks X again.`,
              retry: refused,
            })
          : refused.status >= 400 && refused.status < 500
            ? Effect.succeed({
                mode: "polling" as const,
                reason: `X would not send this app its messages (${refused.operation}: ${refused.message}), so it reads new ones every minute instead.`,
              })
            : Effect.fail(refused),
      ),
    );
    return { ownerId, ...registered };
  }).pipe(
    Effect.tapCause((cause) =>
      event.account.userId === undefined
        ? Effect.void
        : setArrival(
            event.account.userId,
            "waiting",
            `Setting up X's delivery failed and will be tried again: ${Cause.pretty(cause)}`,
          ).pipe(Effect.ignore),
    ),
    Effect.flatMap((outcome) =>
      outcome === undefined
        ? Effect.void
        : Effect.andThen(
            setArrival(outcome.ownerId, outcome.mode, outcome.reason),
            "retry" in outcome ? Effect.fail(outcome.retry) : Effect.void,
          ),
    ),
  );

const unsubscribeMember = (event: Accounts.HookEvent) =>
  Effect.gen(function* () {
    const ownerId = event.account.userId;
    if (ownerId === undefined) return;
    const sql = yield* SqlClient.SqlClient;
    const held = yield* sql<{ subscription_id: string }>`
      SELECT subscription_id FROM subscriptions WHERE owner_id = ${ownerId}`;
    for (const row of held) yield* unsubscribe(event.account, row.subscription_id);
    yield* sql`DELETE FROM subscriptions WHERE owner_id = ${ownerId}`;
  });

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => (event.account.name === "x" ? subscribeMember(event) : Effect.void),
  onUnlink: (event) => (event.account.name === "x" ? unsubscribeMember(event) : Effect.void),
});

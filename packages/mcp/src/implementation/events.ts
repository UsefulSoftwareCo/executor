import { Effect, Match, Predicate, Redacted, Schema } from "effect";
import { McpSchema, type McpServer } from "effect/ai";
import { EventArguments } from "@executor-js/sdk/core";
import type {
  AppEventType,
  McpBackend,
  McpEventError,
  McpEventKey,
  McpEventTarget,
} from "../contracts/backend.ts";
import { withOperationSpan } from "./telemetry.ts";

export const appEventName = "executor.app_event";

const appEventDefinition: McpSchema.EventDefinition = {
  name: appEventName,
  title: "Executor app events",
  description:
    "Events from the user's Executor apps. With no arguments, every event of every app this connection can use, including apps added later. Set app to an app's slug, such as minecraft-watch, for only its events, and event as well, such as server.offline, for only that one. With both, that event's own filters may be added as further arguments. Prefer the narrowest selection the user asked for: every delivery reaches this chat. Each delivery's data is { app, event, data }.",
  delivery: ["webhook"],
  inputSchema: {
    type: "object",
    properties: {
      app: {
        type: "string",
        description: "The app's slug. Omit it to receive every app's events.",
      },
      event: {
        type: "string",
        description: "One event the app declares. Omit it for all of the app's events. Needs app.",
      },
    },
    additionalProperties: {
      type: ["string", "number", "boolean"],
      description: "A filter the selected event declares. Needs app and event.",
    },
  },
  payloadSchema: {
    type: "object",
    properties: {
      app: { type: "string", description: "The slug of the app that emitted the event." },
      event: { type: "string", description: "The event's name within the app." },
      data: { description: "The event's data, as the app declares it." },
    },
    required: ["app", "event", "data"],
    additionalProperties: false,
  },
};

const appEventTypeDefinition = (type: AppEventType): McpSchema.EventDefinition => ({
  name: `${type.slug}.${type.name}`,
  description: type.description,
  delivery: ["webhook"],
  inputSchema: type.filters as McpSchema.EventDefinition["inputSchema"],
  payloadSchema: type.payload as McpSchema.EventDefinition["payloadSchema"],
});

const mcpError = (code: number, message: string, data?: Schema.Json) =>
  new McpSchema.McpErrorBase({ code, message, ...(data === undefined ? {} : { data }) });

const projectError = (error: unknown) =>
  Predicate.isTagged(error, "EventNotFound") ||
  Predicate.isTagged(error, "EventDefinitionChanged") ||
  Predicate.isTagged(error, "EventSubscriptionInvalid") ||
  Predicate.isTagged(error, "EventCallbackFailed") ||
  Predicate.isTagged(error, "EventsUnavailable")
    ? Match.value(error as McpEventError).pipe(
        Match.tagsExhaustive({
          EventNotFound: ({ kind }) =>
            mcpError(
              McpSchema.NOT_FOUND_ERROR_CODE,
              kind === "event" ? "No event with this name" : "No subscription with this key",
              { kind },
            ),
          EventDefinitionChanged: () =>
            mcpError(
              McpSchema.UNSUPPORTED_ERROR_CODE,
              "This event's arguments changed; list events and subscribe again",
              { feature: "inputSchema", reason: "schema_changed" },
            ),
          EventSubscriptionInvalid: ({ field, message }) =>
            mcpError(McpSchema.INVALID_PARAMS_ERROR_CODE, message, { field }),
          EventCallbackFailed: ({ reason }) =>
            mcpError(
              McpSchema.CALLBACK_ENDPOINT_ERROR_CODE,
              "The callback endpoint failed verification",
              {
                reason,
              },
            ),
          EventsUnavailable: () =>
            mcpError(McpSchema.UNSUPPORTED_ERROR_CODE, "This server cannot deliver events", {
              feature: "deliveryMode",
              value: "webhook",
            }),
        }),
      )
    : Predicate.isTagged(error, "GrantForbidden") || Predicate.isTagged(error, "Forbidden")
      ? mcpError(McpSchema.FORBIDDEN_ERROR_CODE, "This connection may not use this event")
      : mcpError(McpSchema.INTERNAL_ERROR_CODE, "The event request failed");

const decodeArguments = (value: unknown) =>
  Schema.decodeUnknownEffect(EventArguments)(value ?? {}).pipe(
    Effect.mapError(() =>
      mcpError(
        McpSchema.INVALID_PARAMS_ERROR_CODE,
        "Event arguments are filter values: strings, numbers or booleans",
        { field: "arguments" },
      ),
    ),
  );

export const eventsHandler = (backend: McpBackend<Error>): McpServer.EventsHandler => {
  const resolve = (name: string) =>
    Effect.gen(function* () {
      const separator = name.indexOf(".");
      if (separator <= 0) return undefined;
      const slug = name.slice(0, separator);
      const event = name.slice(separator + 1);
      const app = (yield* backend.listApps()).find((candidate) => candidate.slug === slug);
      return app === undefined ? undefined : { app: app.id, event };
    });
  const key = (params: {
    readonly name: string;
    readonly arguments?: Readonly<Record<string, Schema.Json>> | undefined;
    readonly delivery: { readonly url: string };
  }) =>
    Effect.gen(function* () {
      const args = yield* decodeArguments(params.arguments);
      if (params.name !== appEventName)
        return {
          name: params.name,
          callbackUrl: params.delivery.url,
          arguments: args,
        } satisfies McpEventKey;
      const { app, event, ...filters } = args;
      if (
        (app !== undefined && (typeof app !== "string" || app === "")) ||
        (event !== undefined && (typeof event !== "string" || event === "")) ||
        (event !== undefined && app === undefined)
      )
        return yield* Effect.fail(
          mcpError(
            McpSchema.INVALID_PARAMS_ERROR_CODE,
            "app is an app's slug and event one of its events; event needs app",
            { field: "arguments" },
          ),
        );
      return {
        name: params.name,
        callbackUrl: params.delivery.url,
        arguments: filters,
        selection: {
          ...(app === undefined ? {} : { app }),
          ...(event === undefined ? {} : { event }),
        },
      } satisfies McpEventKey;
    });
  const target = (subscription: McpEventKey) =>
    Effect.gen(function* () {
      const selection = subscription.selection;
      if (selection === undefined) return yield* resolve(subscription.name);
      if (selection.app === undefined) return { app: null, event: null } as const;
      const app = (yield* backend.listApps()).find((candidate) => candidate.slug === selection.app);
      return app === undefined ? undefined : { app: app.id, event: selection.event ?? null };
    });
  return {
    list: () =>
      (backend.eventDefinitions === undefined
        ? Effect.succeed({ events: [appEventDefinition] })
        : backend.eventDefinitions().pipe(
            Effect.map((types) => ({
              events: [appEventDefinition, ...types.map(appEventTypeDefinition)],
            })),
            Effect.mapError(projectError),
          )
      ).pipe(withOperationSpan("mcp.events.list")),
    subscribe: (params) =>
      Effect.gen(function* () {
        if (params.delivery.mode !== "webhook")
          return yield* Effect.fail(
            mcpError(McpSchema.UNSUPPORTED_ERROR_CODE, "Only webhook delivery is supported", {
              feature: "deliveryMode",
              value: params.delivery.mode,
            }),
          );
        if (params.cursor !== undefined && params.cursor !== null)
          return yield* Effect.fail(
            mcpError(
              McpSchema.UNSUPPORTED_ERROR_CODE,
              "These events do not support replay from a cursor",
              { feature: "cursor" },
            ),
          );
        const subscription = yield* key(params);
        const existing = yield* backend.findEventSubscription(subscription);
        const selected: McpEventTarget | undefined =
          existing === null
            ? yield* target(subscription)
            : existing.app === null
              ? { app: null, event: null }
              : { app: existing.app, event: existing.event };
        if (selected === undefined)
          return yield* Effect.fail(
            mcpError(McpSchema.NOT_FOUND_ERROR_CODE, "No event with this name", {
              kind: "event",
            }),
          );
        const granted = yield* backend.subscribeEvent({
          key: subscription,
          target: selected,
          secret: Redacted.make(params.delivery.secret),
          ...(params.ttlMs === undefined ? {} : { ttlMs: params.ttlMs }),
        });
        return {
          id: granted.id,
          refreshBefore: granted.refreshBefore.toISOString(),
          cursor: null,
          truncated: false,
        };
      }).pipe(
        Effect.mapError((error) =>
          Schema.is(McpSchema.McpErrorBase)(error) ? error : projectError(error),
        ),
        withOperationSpan("mcp.events.subscribe"),
      ),
    unsubscribe: (params) =>
      Effect.gen(function* () {
        const subscription = yield* key(params);
        const existing = yield* backend.findEventSubscription(subscription);
        if (existing === null) return;
        yield* backend.unsubscribeEvent({ app: existing.app, key: subscription });
      }).pipe(
        Effect.mapError((error) =>
          Schema.is(McpSchema.McpErrorBase)(error) ? error : projectError(error),
        ),
        withOperationSpan("mcp.events.unsubscribe"),
      ),
  };
};

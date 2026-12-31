import { Effect, Schema } from "effect";
import type { AppEventType } from "@executor-js/mcp";
import { SqlClient } from "effect/sql";
import {
  StorageError,
  type AccountId,
  type AppId,
  type EventOptions,
  type Executor,
  type OwnerId,
} from "@executor-js/sdk/core";
import type {
  AppDescription,
  EmittedEvent as AppEmittedEvent,
} from "../../../apps-next/src/contract.ts";
import { activeDescription } from "./accounts.ts";

type DeclaredEvents = Effect.Success<ReturnType<NonNullable<EventOptions["newFormatDeclared"]>>>;
type StoredEvent = Parameters<Executor["events"]["record"]>[0]["events"][number];

export type MayUseApp = (
  app: { readonly id: AppId; readonly owner: OwnerId },
  user: string,
) => Effect.Effect<boolean, StorageError>;

export class AppEventsNotRecorded extends Schema.TaggedError<AppEventsNotRecorded>()(
  "AppEventsNotRecorded",
  { app: Schema.String, message: Schema.String },
) {}

const declaredOf = (description: AppDescription | undefined): DeclaredEvents =>
  Object.fromEntries(
    (description?.events ?? []).map((event) => [
      event.name,
      { description: event.description, payload: event.payload, filters: event.filters },
    ]),
  ) as DeclaredEvents;

const emittedDescription = (sql: SqlClient.SqlClient, app: string, build: string) =>
  Effect.map(
    sql`select description from apps_host_deployments
      where app = ${app} and build = ${build}
      order by created_at desc limit 1`,
    (rows) =>
      rows[0] === undefined
        ? undefined
        : ((typeof rows[0]["description"] === "string"
            ? JSON.parse(rows[0]["description"])
            : rows[0]["description"]) as AppDescription),
  );

const declaredByBuild = (sql: SqlClient.SqlClient, app: string, builds: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const active = yield* newFormatDeclared(sql)(app as AppId);
    const byBuild = new Map<string, DeclaredEvents>();
    for (const build of builds) {
      const description = yield* emittedDescription(sql, app, build).pipe(
        Effect.mapError(() => new StorageError()),
      );
      if (description !== undefined) byBuild.set(build, declaredOf(description));
    }
    return (event: AppEmittedEvent): DeclaredEvents =>
      (event.build === undefined || event.build === null ? undefined : byBuild.get(event.build)) ??
      active;
  });

export const newFormatDeclared =
  (sql: SqlClient.SqlClient) =>
  (app: AppId): Effect.Effect<DeclaredEvents, StorageError> =>
    activeDescription(sql, app).pipe(
      Effect.map(declaredOf),
      Effect.mapError(() => new StorageError()),
    );

const scalar = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

const filtersOf = (declared: DeclaredEvents, name: string, data: unknown) => {
  const properties = (declared[name]?.filters as { properties?: Record<string, unknown> })
    ?.properties;
  const fields = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  return Object.fromEntries(
    Object.keys(properties ?? {}).flatMap((key) =>
      scalar(fields[key]) ? [[key, fields[key]] as const] : [],
    ),
  );
};

const EVENT_DATA_BYTES = 250 * 1024;
const EVENT_ID_CHARS = 200;
const ACCOUNT_ID = /^acc_[\x21-\x7e]{1,251}$/u;

export interface AppEventsRecorded {
  readonly refused: ReadonlyArray<{ readonly seq: number; readonly reason: string }>;
}

const refusalOf = (declared: DeclaredEvents, event: AppEmittedEvent): string | undefined => {
  if (!Object.hasOwn(declared, event.name))
    return `the app does not declare an event named ${event.name}`;
  if (event.id.length === 0 || event.id.length > EVENT_ID_CHARS)
    return `its id is not 1 to ${EVENT_ID_CHARS} characters`;
  if (typeof event.account === "string" && event.member === null)
    return "it names a member's account but no member";
  if (typeof event.account === "string" && !ACCOUNT_ID.test(event.account))
    return "it names an account by an id that is not Executor's";
  if (!Number.isSafeInteger(event.occurredAt) || event.occurredAt < 0)
    return "its time is not a whole number of milliseconds since the epoch";
  const text = (() => {
    try {
      return JSON.stringify(event.data);
    } catch {
      return undefined;
    }
  })();
  if (text === undefined) return "its data is not JSON";
  if (new TextEncoder().encode(text).byteLength > EVENT_DATA_BYTES)
    return `its data is larger than ${EVENT_DATA_BYTES} bytes`;
  return undefined;
};

export const recordAppEvents =
  (executor: Executor, sql: SqlClient.SqlClient, mayUse: MayUseApp) =>
  (
    app: string,
    events: ReadonlyArray<AppEmittedEvent>,
  ): Effect.Effect<AppEventsRecorded, AppEventsNotRecorded> =>
    Effect.gen(function* () {
      if (events.length === 0) return { refused: [] };
      const declaredFor = yield* declaredByBuild(
        sql,
        app,
        new Set(
          events.flatMap((event) =>
            event.build === undefined || event.build === null ? [] : [event.build],
          ),
        ),
      );
      const refused: Array<{ seq: number; reason: string }> = events.flatMap((event) => {
        const reason = refusalOf(declaredFor(event), event);
        return reason === undefined ? [] : [{ seq: event.seq, reason }];
      });
      const named = [
        ...new Set(
          events.flatMap((event) =>
            event.member !== null && !refused.some((entry) => entry.seq === event.seq)
              ? [event.member]
              : [],
          ),
        ),
      ];
      if (named.length > 0) {
        const owner = yield* sql<{ readonly owner: string }>`select owner from executor_apps
          where id = ${app}`.pipe(
          Effect.map((rows) => rows[0]?.owner),
          Effect.mapError(() => new StorageError()),
        );
        const allowed = new Set<string>();
        if (owner !== undefined)
          for (const member of named)
            if (yield* mayUse({ id: app as AppId, owner: owner as OwnerId }, member))
              allowed.add(member);
        for (const event of events)
          if (
            event.member !== null &&
            !allowed.has(event.member) &&
            !refused.some((entry) => entry.seq === event.seq)
          )
            refused.push({
              seq: event.seq,
              reason: `the member it names (${event.member}) is not in the app's organisation or may not use the app, so it is delivered to no one`,
            });
        refused.sort((a, b) => a.seq - b.seq);
      }
      const refusedSeqs = new Set(refused.map((entry) => entry.seq));
      const kept = events.filter((event) => !refusedSeqs.has(event.seq));
      if (kept.length > 0) {
        const emitted: Array<StoredEvent> = kept.map((event) => ({
          name: event.name,
          id: event.id,
          occurredAt: event.occurredAt,
          data: event.data as StoredEvent["data"],
          filters: filtersOf(declaredFor(event), event.name, event.data),
          account: null,
        }));
        const sources = kept.map(({ member, account }) => ({
          member,
          account: (account ?? null) as AccountId | null,
        }));
        const groups = new Map(
          sources.map((source) => [JSON.stringify([source.member, source.account]), source]),
        );
        for (const { member, account } of groups.values())
          yield* executor.events.record({
            app: app as AppId,
            accounts: account === null ? [] : [account],
            events: emitted.flatMap((event, index) =>
              sources[index]?.member === member && sources[index].account === account
                ? [{ ...event, account }]
                : [],
            ),
            ...(member === null ? {} : { member }),
          });
      }
      return { refused };
    }).pipe(
      Effect.mapError(
        (error) =>
          new AppEventsNotRecorded({
            app,
            message: `The app's events could not be recorded: ${error._tag}`,
          }),
      ),
    );

export const declaredEventTypesByApp = (
  executor: Executor,
  apps: ReadonlyArray<{ readonly id: AppId; readonly slug: string }>,
): Effect.Effect<
  ReadonlyArray<{ readonly app: AppId; readonly events: ReadonlyArray<AppEventType> }>,
  StorageError
> =>
  Effect.forEach(
    apps,
    (app) =>
      executor.events.definitions({ app: app.id }).pipe(
        Effect.map((definitions) => ({
          app: app.id,
          events: definitions.map((definition): AppEventType => ({
            slug: app.slug,
            name: definition.name,
            description: definition.description,
            filters: definition.filters as Readonly<Record<string, unknown>>,
            payload: definition.payload as Readonly<Record<string, unknown>>,
          })),
        })),
      ),
    { concurrency: 4 },
  );

export const declaredEventTypes = (
  executor: Executor,
  apps: ReadonlyArray<{ readonly id: AppId; readonly slug: string }>,
): Effect.Effect<ReadonlyArray<AppEventType>, StorageError> =>
  declaredEventTypesByApp(executor, apps).pipe(
    Effect.map((each) => each.flatMap((declared) => declared.events)),
  );

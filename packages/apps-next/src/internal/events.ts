/**
 * An MCP server's events (`McpServer.event`, `McpServer.events`): what the app announces for others
 * to subscribe to. An event is declared once, at module level, registered on the app's MCP server,
 * and emitted from any handler, tool, route, workflow, activity or scheduled job. Executor stores
 * each event and delivers it to subscribers of `executor.app_event`.
 *
 * An event is written to the app's own database when it is emitted, on whatever connection is
 * current: inside `sql.withTransaction` it commits or rolls back with the transaction; outside one
 * it is kept even if the handler fails afterwards.
 */
import { Clock, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { EventDescription } from "../contract.ts";

/** Today's event limits, the same for both formats. */
export const limits = {
  maxDataBytes: 250 * 1024,
  maxDescriptionLength: 1000,
  maxIdLength: 200,
  maxNameLength: 64,
} as const;

const NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/u;

type Scalar = string | number | boolean;
type ScalarKeys<A> = { [K in keyof A]-?: A[K] extends Scalar ? K : never }[keyof A] & string;

/** An emit the event's limits refuse: data too large, or an id too long. */
export class EventRefused extends Schema.TaggedError<EventRefused>()("EventRefused", {
  event: Schema.String,
  message: Schema.String,
}) {}

/** An emit of an event the app's MCP server does not register (`McpServer.events`). */
export class EventNotRegistered extends Schema.TaggedError<EventNotRegistered>()(
  "EventNotRegistered",
  { event: Schema.String, message: Schema.String },
) {}

/** An event the app may emit. */
export interface Event<Name extends string, A> {
  readonly name: Name;
  readonly description: string;
  readonly payload: Schema.Codec<A, unknown>;
  /** Fields of the payload, each a string, number or boolean, that a subscriber may filter on. */
  readonly filters: ReadonlyArray<ScalarKeys<A>>;
  /**
   * Emit the event. An event is identified by its name and `id`: two emits of this event with one
   * `id` are one event, while another event emitted with the same `id` is a different one. Give an
   * `id` where a retry could emit the event again. `occurredAt` is epoch milliseconds and defaults
   * to now. `member` is the user id the event is for (`account.userId`, the caller's id): only
   * that member's subscriptions receive it. Without `member` (or with `undefined`, as an app
   * account's `userId` is), every matching subscription of anyone who may use the app receives it,
   * so an event about one person's data must pass it. An empty `member` is refused.
   */
  readonly emit: (
    data: A,
    options?: {
      readonly id?: string;
      readonly occurredAt?: number;
      readonly member?: string | undefined;
    },
  ) => Effect.Effect<void, EventRefused | EventNotRegistered>;
}

/** What `describe()` reports of a declared event. */
export interface Declared {
  readonly name: string;
  readonly description: string;
  readonly payload: Schema.Top;
  readonly filters: ReadonlyArray<string>;
}

/** The names the app's MCP server registers, in this copy of the app. */
const registered = new Set<string>();

/** Register events on the server: they are listed, described at deploy, and may be emitted. */
export const register = (events: ReadonlyArray<{ readonly name: string }>) => {
  for (const event of events) registered.add(event.name);
};

/** Declared events the server does not register, by name. */
export const unregistered = (): Array<string> =>
  declarations.events.filter((event) => !registered.has(event.name)).map((event) => event.name);

/** One declared event, in its description's shape. */
export const describe = (event: Declared): EventDescription => {
  const document = Schema.toJsonSchemaDocument(event.payload);
  const definitions = Object.keys(document.definitions).length > 0;
  const payload: Record<string, unknown> = {
    ...document.schema,
    ...(definitions ? { $defs: document.definitions } : {}),
  };
  const properties = (document.schema as { properties?: Record<string, unknown> }).properties ?? {};
  return {
    name: event.name,
    description: event.description,
    payload,
    filters: {
      type: "object",
      properties: Object.fromEntries(
        event.filters.map((field) => [field, properties[field] ?? {}]),
      ),
      additionalProperties: false,
    },
  };
};

/** The events the app's MCP server registers, for its description. */
export const described = (): Array<EventDescription> =>
  declarations.events.filter((event) => registered.has(event.name)).map(describe);

/** Every event the app declared with `McpServer.event`, in declaration order. */
export const declarations: { readonly events: Array<Declared> } = { events: [] };

/** The outbox: emitted events not yet taken by the host. */
export const OUTBOX = "apps_event_outbox";

/**
 * The build this copy was loaded with, kept on each event it emits, so the host judges the event
 * by the deployment that emitted it even after another is active. Set once when the copy starts.
 */
export const emittingBuild: { current: string | null } = { current: null };

/**
 * Columns the outbox gained after it was first made, each nullable and added in place to an older
 * table: the emitting build, and when the row was written (a row from before counts from the
 * first report that sees it).
 */
export const LATER_COLUMNS = ["build TEXT", "written_at INTEGER"] as const;

/** The outbox, with its later columns on a table made before them. */
const ensureOutbox = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${OUTBOX} (seq INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, event_id TEXT NOT NULL, occurred_at INTEGER NOT NULL, data TEXT NOT NULL, member TEXT, ${LATER_COLUMNS.join(", ")}, UNIQUE (name, event_id))`,
    ).raw;
    const columns = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${OUTBOX})`);
    for (const column of LATER_COLUMNS)
      if (!columns.some((existing) => column.startsWith(`${existing.name} `)))
        yield* sql.unsafe(`ALTER TABLE ${OUTBOX} ADD COLUMN ${column}`).raw;
  });

/**
 * Declare an event. `name` is dotted lower-case words, such as `issue.opened`, at most 64
 * characters; `filters` names payload fields whose values are strings, numbers or booleans.
 */
export const event = <const Name extends string, A>(
  name: Name,
  options: {
    readonly description: string;
    readonly payload: Schema.Codec<A, unknown>;
    readonly filters?: ReadonlyArray<ScalarKeys<A>>;
  },
): Event<Name, A> => {
  if (!NAME.test(name) || name.length > limits.maxNameLength)
    throw new Error(
      `Event name "${name}" must be dotted lower-case words, such as issue.opened, of at most ${limits.maxNameLength} characters`,
    );
  if (options.description.length === 0 || options.description.length > limits.maxDescriptionLength)
    throw new Error(
      `Event "${name}" needs a description of 1 to ${limits.maxDescriptionLength} characters`,
    );
  const filters = options.filters ?? [];
  const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(options.payload)));
  const emit: Event<Name, A>["emit"] = (data, emitted) =>
    Effect.gen(function* () {
      if (!registered.has(name))
        return yield* new EventNotRegistered({
          event: name,
          message: `Event "${name}" is not among the events the app's MCP server registers (McpServer.events)`,
        });
      const text = yield* encode(data).pipe(Effect.orDie);
      const bytes = new TextEncoder().encode(text).byteLength;
      if (bytes > limits.maxDataBytes)
        return yield* new EventRefused({
          event: name,
          message: `Event "${name}" has ${bytes} bytes of data; an event may have at most ${limits.maxDataBytes}`,
        });
      const id = emitted?.id ?? crypto.randomUUID();
      if (id.length === 0 || id.length > limits.maxIdLength)
        return yield* new EventRefused({
          event: name,
          message: `Event "${name}" needs an id of 1 to ${limits.maxIdLength} characters`,
        });
      const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
      if (Option.isNone(sql))
        return yield* Effect.die(new Error(`${name}.emit needs the app's database`));
      const member = emitted?.member ?? null;
      if (member !== null && member.trim().length === 0)
        return yield* new EventRefused({
          event: name,
          message: `Event "${name}" names a member that is empty; pass the member's user id, or no member for everyone who may use the app`,
        });
      const occurredAt = emitted?.occurredAt ?? Date.now();
      yield* ensureOutbox(sql.value);
      const writtenAt = yield* Clock.currentTimeMillis;
      yield* sql.value`INSERT INTO ${sql.value(OUTBOX)} (name, event_id, occurred_at, data, member, build, written_at) VALUES (${name}, ${id}, ${occurredAt}, ${text}, ${member}, ${emittingBuild.current}, ${writtenAt}) ON CONFLICT (name, event_id) DO NOTHING`;
    }).pipe(Effect.catchTag("SqlError", Effect.die));
  const declared = { name, description: options.description, payload: options.payload, filters };
  const earlier = declarations.events.findIndex((event) => event.name === name);
  if (earlier === -1) declarations.events.push(declared);
  else declarations.events[earlier] = declared;
  return { name, description: options.description, payload: options.payload, filters, emit };
};

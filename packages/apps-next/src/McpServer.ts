/**
 * Effect's `McpServer`, with `toolCatalog`: tools a server reads on each
 * request, as the caller. Import it from `apps` in place of `effect/ai`'s:
 * every other name is Effect's own. When an Effect release has
 * `McpServer.toolCatalog`, import `McpServer` from `effect/ai` again and
 * nothing else changes.
 *
 * `layerHttpRequestScoped` from this module builds Effect's own server for
 * each request, replays the app's registrations into it, and registers the
 * caller's catalog items for the method asked, so Effect writes every answer.
 * The Effect behaviours this leans on, and the scenario that pins each, are in
 * `docs/mcp-server-catalog.md`: read it before upgrading Effect.
 *
 * Only `layerHttpRequestScoped` from this module serves catalogs. A catalog
 * under Effect's own `layerHttpRequestScoped` does not compile: it needs the
 * `ToolCatalogs` service this module's layer provides.
 */
import { Cause, Context, Effect, Layer, Option, Predicate, Schema, SchemaAST, Scope } from "effect";
import { McpSchema, McpServer as Base, Tool, Toolkit } from "effect/ai";
import type { McpProtocol } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { CALL_HEADER } from "./contract.ts";
import * as Accounts from "./Accounts.ts";
import * as Parts from "./Parts.ts";
import { residentContext } from "./internal/resident.ts";
import * as Events from "./internal/events.ts";
import { refusedSkills } from "./internal/refused-skills.ts";

export const McpServer = Base.McpServer;
export type McpServer = Base.McpServer;
export const clientCapabilities = Base.clientCapabilities;
export const decodeNameHeader = Base.decodeNameHeader;
export const elicit = Base.elicit;
export const layer = Base.layer;
export const layerHttp = Base.layerHttp;
export const layerStdio = Base.layerStdio;
export const prompt = Base.prompt;
export const registerPrompt = Base.registerPrompt;
export const registerResource = Base.registerResource;
export const resource = Base.resource;
export const run = Base.run;

/** An empty `Schema.Struct({})` also takes arrays, so Effect refuses it as a tool's parameters. */
const takesNothing = (parameters: Schema.Constraint) => {
  const { ast } = parameters;
  return (
    SchemaAST.isObjects(ast) &&
    ast.propertySignatures.length === 0 &&
    ast.indexSignatures.length === 0 &&
    ast.encoding === undefined &&
    ast.checks === undefined
  );
};

const withEmptyParams = <Tools extends Record<string, Tool.Any>>(
  registered: Toolkit.Toolkit<Tools>,
): Toolkit.Toolkit<Tools> => {
  const tools: ReadonlyArray<Tool.Any> = Object.values(registered.tools);
  if (!tools.some((tool) => takesNothing(tool.parametersSchema))) return registered;
  return Toolkit.make(
    ...tools.map((tool) =>
      takesNothing(tool.parametersSchema)
        ? (tool as Tool.Tool<string, never>).setParameters(Tool.EmptyParams)
        : tool,
    ),
  ) as never;
};

/**
 * Effect's `McpServer.registerToolkit`, in which a tool whose `parameters` are an empty
 * `Schema.Struct({})` takes no input, as one that leaves `parameters` out.
 */
export const registerToolkit: typeof Base.registerToolkit = (registered, options) =>
  Base.registerToolkit(withEmptyParams(registered), options);

/**
 * Effect's `McpServer.toolkit`, in which a tool whose `parameters` are an empty
 * `Schema.Struct({})` takes no input, as one that leaves `parameters` out.
 */
export const toolkit: typeof Base.toolkit = (registered, options) =>
  Base.toolkit(withEmptyParams(registered), options);

export type McpRequest<Kind extends string, T> = Base.McpRequest<Kind, T>;
export declare namespace McpRequest {
  export type From<Kind extends string, R> = Base.McpRequest.From<Kind, R>;
  export type Only<Kind extends string, A> = Base.McpRequest.Only<Kind, A>;
  export type Without<A> = Base.McpRequest.Without<A>;
}
export declare namespace middleware {
  export type Fn<Provides, E, R> = Base.middleware.Fn<Provides, E, R>;
  export type Make<Provides> = Base.middleware.Make<Provides>;
}
export declare namespace visibility {
  export type Check<E, R> = Base.visibility.Check<E, R>;
}
export type MiddlewareSuccess = Base.MiddlewareSuccess;
export type MiddlewareMethod = Base.MiddlewareMethod;
export type MiddlewareOptions = Base.MiddlewareOptions;
export type Middleware<
  Config extends {
    provides: unknown;
    error: McpSchema.McpErrorBase;
    requires: unknown;
    layerError: unknown;
    layerRequires: unknown;
  },
> = Base.Middleware<Config>;
export type CacheHint = Base.CacheHint;
export type CacheHints = Base.CacheHints;
export type ProvidedServices<
  Protocols extends ReadonlyArray<McpProtocol.ProtocolAdapter>,
  Http extends boolean = false,
> = Base.ProvidedServices<Protocols, Http>;
export type ToolkitRequirements<Tools extends Record<string, Tool.Any>> =
  Base.ToolkitRequirements<Tools>;
export type ValidateCompletions<Completions, Keys extends string> = Base.ValidateCompletions<
  Completions,
  Keys
>;
export type CompletionServices<Completions> = Base.CompletionServices<Completions>;
export type ResourceCompletions<Schemas extends ReadonlyArray<Schema.Constraint>> =
  Base.ResourceCompletions<Schemas>;
export type ResourceRequirements<R> = Base.ResourceRequirements<R>;
export type ResourceTemplateRequirements<
  Schemas extends ReadonlyArray<Schema.Constraint>,
  R,
  Completions,
> = Base.ResourceTemplateRequirements<Schemas, R, Completions>;
export type PromptRequirements<
  Params extends Schema.Struct.Fields,
  R,
  Completions,
> = Base.PromptRequirements<Params, R, Completions>;
export type SkillFile = Base.SkillFile;
export type SkillOptions = Base.SkillOptions;
export type SkillRegistration = Base.SkillRegistration;

/**
 * Tools a server reads on each request, for {@link toolCatalog}.
 *
 * `list` returns the tools the current request is served. `call` runs the
 * named tool with its arguments, or returns `undefined` when the request is
 * served no tool of that name; it does not depend on `list`.
 */
export interface ToolCatalog<R = never> {
  /**
   * How a failed listing names this catalog to Executor, beside the tools the others listed.
   * Default: `catalog-<n>`, its position among the server's catalogs. A part's own failure
   * data (`data.prefix`) names it first.
   */
  readonly name?: string | undefined;
  readonly list: Effect.Effect<ReadonlyArray<McpSchema.Tool>, McpSchema.McpErrorBase, R>;
  readonly call: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<
    McpSchema.CallToolResult | McpSchema.InputRequired | undefined,
    McpSchema.InternalError | McpSchema.InvalidParams,
    R
  >;
  /**
   * Whether a person is asked before the named tool runs with these arguments:
   * `"ask"`, `"allow"`, or `null` for the host's default; `undefined` when the
   * request is served no tool of that name. Answers Executor's
   * `executor/approval`, asked before the call, as the caller; it never runs
   * the tool. Either the plain answer or a {@link DecidedApproval} is
   * accepted: a catalog that lists `io.executor/revision` answers the latter,
   * naming the revision it decided on, so Executor calls exactly that
   * revision, now or once a person approves.
   */
  readonly approval?:
    | ((
        name: string,
        args: Readonly<Record<string, unknown>>,
      ) => Effect.Effect<ApprovalAnswer | DecidedApproval | null | undefined, never, R>)
    | undefined;
  /**
   * One tool's full record without listing, or `undefined` when the request is
   * served no tool of that name. With it, Executor's own listings carry this
   * catalog's tools as summaries (name, title, description, annotations, an
   * object input schema and `_meta["io.executor/describe"]: "per-tool"`), and
   * Executor asks `executor/describe` for a tool's schemas when it needs them.
   * Other clients still list every tool whole.
   */
  readonly describe?:
    | ((name: string) => Effect.Effect<McpSchema.Tool | undefined, McpSchema.InternalError, R>)
    | undefined;
  /**
   * The tools `list` answers, read without their schemas, for a catalog with `describe`:
   * Executor's own listings carry only summaries, so a catalog that keeps its tools' schemas
   * apart (an OpenAPI document's) answers them without building a schema. Its failures are
   * `list`'s. Default: `list`.
   */
  readonly summaries?:
    | Effect.Effect<ReadonlyArray<McpSchema.Tool>, McpSchema.McpErrorBase, R>
    | undefined;
}

export type ApprovalAnswer = Parts.ApprovalAnswer;

/** An approval answer bound to the revision of the tool's definition it was decided on. */
export interface DecidedApproval {
  readonly approval: ApprovalAnswer | null;
  readonly revision: string;
}

/** The listed `_meta` key that marks a summary whose schemas `executor/describe` answers. */
export const DESCRIBE_META = "io.executor/describe" as const;

/** The method Executor asks for one tool's full record, as the caller, never running it. */
export const DESCRIBE_METHOD = "executor/describe" as const;

export const APPROVAL_META = Parts.APPROVAL_META;

export const APPROVAL_METHOD = Parts.APPROVAL_METHOD;

interface RegisteredCatalog {
  readonly name: string | undefined;
  readonly list: Effect.Effect<ReadonlyArray<McpSchema.Tool>, McpSchema.McpErrorBase>;
  readonly call: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<
    McpSchema.CallToolResult | McpSchema.InputRequired | undefined,
    McpSchema.InternalError | McpSchema.InvalidParams
  >;
  readonly approval: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<ApprovalAnswer | DecidedApproval | null | undefined>;
  readonly describe:
    | ((name: string) => Effect.Effect<McpSchema.Tool | undefined, McpSchema.InternalError>)
    | undefined;
  readonly summaries: Effect.Effect<ReadonlyArray<McpSchema.Tool>, McpSchema.McpErrorBase>;
}

/** The catalogs of one server. Only `layerHttpRequestScoped` from `apps` provides it. */
export class ToolCatalogs extends Context.Service<
  ToolCatalogs,
  {
    readonly entries: Array<RegisteredCatalog>;
    readonly prompts: Array<RegisteredPromptCatalog>;
    readonly instructions: Array<RegisteredInstructions>;
    readonly resources: Array<RegisteredResourceCatalog>;
    readonly skills: Array<RegisteredSkillCatalog>;
    readonly prefixes: Array<string | null>;
    readonly events: Array<Events.Declared>;
    readonly eventCatalogs: Array<RegisteredEventCatalog>;
  }
>()("apps/McpServer/ToolCatalogs (provided by McpServer.layerHttpRequestScoped from apps)") {}

/**
 * Serve tools the server reads on each request, beside the tools registered
 * with `toolkit`. `list` runs on every `tools/list`, after the registered
 * tools, at once with the server's other catalogs, which keep their order in
 * the listing; a listed tool whose name is taken is left out with a warning. `call`
 * runs on a `tools/call` no registered tool answers, in the order catalogs
 * were registered, without listing first; when none answers, the call fails as
 * for an unknown tool. Both run inside the HTTP request, so `Session.current`
 * and `accounts.user.x.mine` give the caller, and a resource either acquires
 * in its scope is released when the request ends. A `list` failure is that
 * listing's error, with its code, message and data.
 */
/**
 * Prompts a server reads on each request, for {@link promptCatalog}. `list`
 * returns the prompts the current request is served. `get` builds the named
 * prompt with its arguments, and `complete` offers values for one of its
 * arguments; each returns `undefined` for a prompt the request is not served,
 * and neither lists first.
 */
export interface PromptCatalog<R = never> {
  readonly list: Effect.Effect<ReadonlyArray<McpSchema.Prompt>, McpSchema.McpErrorBase, R>;
  readonly get: (
    name: string,
    args: Readonly<Record<string, string>>,
  ) => Effect.Effect<
    McpSchema.GetPromptResult | undefined,
    McpSchema.InternalError | McpSchema.InvalidParams,
    R
  >;
  readonly complete: (
    name: string,
    argument: { readonly name: string; readonly value: string },
    context: { readonly arguments?: Readonly<Record<string, string>> | undefined } | undefined,
  ) => Effect.Effect<McpSchema.CompleteResult | undefined, McpSchema.InternalError, R>;
}

/**
 * Instructions a part reads on each discovery, as the caller: a proxied remote
 * server's own. `prefix` heads them, or `null` for a part whose text is taken
 * as it is. `read` answers `undefined` when the caller is served none.
 */
interface RegisteredInstructions {
  readonly prefix: string | null;
  readonly read: Effect.Effect<
    | {
        readonly title: string | undefined;
        readonly text: string;
        readonly icons?: ReadonlyArray<McpSchema.Icon> | undefined;
      }
    | undefined
  >;
}

/** The longest text one part's instructions may add; a longer text is cut and says so. */
export const PART_INSTRUCTIONS_LIMIT = 8_000;

const partInstructions = (part: {
  readonly prefix: string | null;
  readonly title: string | undefined;
  readonly text: string;
}) => {
  const text =
    part.text.length <= PART_INSTRUCTIONS_LIMIT
      ? part.text
      : `${part.text.slice(0, PART_INSTRUCTIONS_LIMIT)}\n\n(${part.text.length - PART_INSTRUCTIONS_LIMIT} more characters of these instructions were left out.)`;
  const heading =
    part.prefix === null
      ? part.title
      : part.title === undefined || part.title === part.prefix
        ? part.prefix
        : `${part.prefix}: ${part.title}`;
  return heading === undefined ? text : `## ${heading}\n\n${text}`;
};

interface RegisteredPromptCatalog {
  readonly list: Effect.Effect<ReadonlyArray<McpSchema.Prompt>, McpSchema.McpErrorBase>;
  readonly get: (
    name: string,
    args: Readonly<Record<string, string>>,
  ) => Effect.Effect<
    McpSchema.GetPromptResult | undefined,
    McpSchema.InternalError | McpSchema.InvalidParams
  >;
  readonly complete: (
    name: string,
    argument: { readonly name: string; readonly value: string },
    context: { readonly arguments?: Readonly<Record<string, string>> | undefined } | undefined,
  ) => Effect.Effect<McpSchema.CompleteResult | undefined, McpSchema.InternalError>;
}

/**
 * Serve prompts the server reads on each request, beside the prompts registered
 * with `prompt`, with the rules of {@link toolCatalog}: registered prompts come
 * first and keep their names, catalogs are asked in order, a `prompts/get` or
 * `completion/complete` never lists, and all run in the request.
 */
type RequestServices = HttpServerRequest.HttpServerRequest | Scope.Scope;

const resident = <R>() => Effect.map(residentContext<R>(), Context.omit(Base.McpServer));

/**
 * Resources a server reads on each request, for {@link resourceCatalog}. `list` and
 * `templates` return what the current request is served; `read` reads one resource by its
 * URI, or returns `undefined` when the request is served none at that URI, without listing.
 */
export interface ResourceCatalog<R = never> {
  /** How this catalog is named when a read is refused because another catalog also claims its URI. */
  readonly name?: string | undefined;
  /**
   * Whether this catalog serves the URI, without reading it. When given, a read goes only to the
   * catalog that claims the URI, and a URI two catalogs claim is refused, naming both.
   */
  readonly owns?: ((uri: string, fresh: boolean) => Effect.Effect<boolean, never, R>) | undefined;
  readonly list: Effect.Effect<ReadonlyArray<McpSchema.Resource>, McpSchema.McpErrorBase, R>;
  readonly templates: Effect.Effect<
    ReadonlyArray<McpSchema.ResourceTemplate>,
    McpSchema.McpErrorBase,
    R
  >;
  readonly read: (
    uri: string,
  ) => Effect.Effect<McpSchema.ReadResourceResult | undefined, McpSchema.InternalError, R>;
}

interface RegisteredResourceCatalog {
  readonly name: string;
  readonly owns: ((uri: string, fresh: boolean) => Effect.Effect<boolean>) | undefined;
  readonly list: Effect.Effect<ReadonlyArray<McpSchema.Resource>, McpSchema.McpErrorBase>;
  readonly templates: Effect.Effect<
    ReadonlyArray<McpSchema.ResourceTemplate>,
    McpSchema.McpErrorBase
  >;
  readonly read: (
    uri: string,
  ) => Effect.Effect<McpSchema.ReadResourceResult | undefined, McpSchema.InternalError>;
}

/**
 * Serve resources and resource templates the server reads on each request, beside those
 * registered the ordinary way, with the rules of {@link toolCatalog}: registered ones come
 * first and keep their URIs, catalogs are asked in order, a `resources/read` never lists, and
 * all run in the request, after Effect has admitted it.
 */
export const resourceCatalog = <R>(
  catalog: ResourceCatalog<R>,
): Layer.Layer<never, never, ToolCatalogs | Exclude<R, RequestServices>> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const catalogs = yield* ToolCatalogs;
      const services = yield* resident<Exclude<R, RequestServices>>();
      const provided = <A, E>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideContext(effect, services) as Effect.Effect<A, E>;
      const owns = catalog.owns;
      catalogs.resources.push({
        name: catalog.name ?? `catalog-${catalogs.resources.length + 1}`,
        owns: owns === undefined ? undefined : (uri, fresh) => provided(owns(uri, fresh)),
        list: provided(catalog.list),
        templates: provided(catalog.templates),
        read: (uri) => provided(catalog.read(uri)),
      });
    }),
  );

/**
 * Skills a server reads on each request, for {@link skillCatalog}. `list` returns every skill
 * the current request is served, each with all its files. `read` returns the one skill whose
 * `SKILL.md` or other file is at `uri`, or `undefined` when the request is served none there,
 * without listing.
 */
export interface SkillCatalog<R = never> {
  readonly list: Effect.Effect<ReadonlyArray<Base.SkillOptions>, McpSchema.McpErrorBase, R>;
  readonly read: (
    uri: string,
  ) => Effect.Effect<Base.SkillOptions | undefined, McpSchema.InternalError, R>;
}

interface RegisteredSkillCatalog {
  readonly list: Effect.Effect<ReadonlyArray<Base.SkillOptions>, McpSchema.McpErrorBase>;
  readonly read: (
    uri: string,
  ) => Effect.Effect<Base.SkillOptions | undefined, McpSchema.InternalError>;
}

/**
 * Serve skills the server reads on each request, beside those registered with `skill`, with the
 * rules of {@link toolCatalog}: registered skills come first and keep their URIs (a catalog
 * skill that overlaps one is left out with a warning), catalogs are asked in order, a
 * `skills/get` or a read of a skill's file never lists, and all run in the request, after
 * Effect has admitted it. A skill Effect refuses (no frontmatter, a name that is not its
 * directory's, too many files) is left out with a warning.
 */
export const skillCatalog = <R>(
  catalog: SkillCatalog<R>,
): Layer.Layer<never, never, ToolCatalogs | Exclude<R, RequestServices>> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const catalogs = yield* ToolCatalogs;
      const services = yield* resident<Exclude<R, RequestServices>>();
      const provided = <A, E>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideContext(effect, services) as Effect.Effect<A, E>;
      catalogs.skills.push({
        list: provided(catalog.list),
        read: (uri) => provided(catalog.read(uri)),
      });
    }),
  );

const placeholderSkill = (uri: string): Base.SkillOptions => {
  const name = uri.slice(0, -"/SKILL.md".length).split("/").at(-1) ?? "placeholder";
  return {
    uri,
    files: { "SKILL.md": `---\nname: ${name}\ndescription: Never served.\n---\n` },
  };
};

const skillUriOf = (uri: string) => (uri.endsWith("/SKILL.md") ? uri : undefined);

export const promptCatalog = <R>(
  catalog: PromptCatalog<R>,
): Layer.Layer<never, never, ToolCatalogs | Exclude<R, RequestServices>> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const catalogs = yield* ToolCatalogs;
      const services = yield* resident<Exclude<R, RequestServices>>();
      const provided = <A, E>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideContext(effect, services) as Effect.Effect<A, E>;
      catalogs.prompts.push({
        list: provided(catalog.list),
        get: (name, args) => provided(catalog.get(name, args)),
        complete: (name, argument, context) => provided(catalog.complete(name, argument, context)),
      });
    }),
  );

/** An event the app may emit: see {@link event}. */
export type Event<Name extends string, A> = Events.Event<Name, A>;
/** The account an event came from, by Executor's id: see {@link event}. */
export type EventAccount = Events.EventAccount;
/** An emit the event's limits refuse: data too large, or an id too long. */
export const EventRefused = Events.EventRefused;
export type EventRefused = Events.EventRefused;
/** An emit of an event the server does not register with {@link events}. */
export const EventNotRegistered = Events.EventNotRegistered;
export type EventNotRegistered = Events.EventNotRegistered;

/**
 * Declare an event the app may announce: a dotted lower-case `name` (such as `issue.opened`, at
 * most 64 characters), a `description`, the `payload` schema, and the payload fields (strings,
 * numbers or booleans) a subscriber may filter on. Declare it once, at module level, and register
 * it on the server with {@link events}. Its `emit` writes the event to the app's own database on
 * the current connection, so inside `sql.withTransaction` it commits or rolls back with it. An
 * event is identified by its name and `id`: two emits of one event with one `id` are one event,
 * and two different events with one `id` are two. Executor stores and delivers it to subscribers of
 * `executor.app_event`.
 */
export const event = Events.event;

/**
 * Register events on the server, beside its toolkits: the server lists them (`events/list`) and
 * Executor learns them at deploy. Emitting an event no server registers fails with
 * {@link EventNotRegistered}.
 */
export const events = (
  ...registered: ReadonlyArray<Events.Declared>
): Layer.Layer<never, never, ToolCatalogs> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const catalogs = yield* ToolCatalogs;
      catalogs.events.push(...registered);
      Events.register(registered);
    }),
  );

/** An event a catalog lists for `events/list`, in the MCP events extension's shape. */
export interface CatalogEvent {
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly delivery: ReadonlyArray<string>;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly payloadSchema?: Readonly<Record<string, unknown>> | undefined;
  readonly _meta?: Readonly<Record<string, unknown>> | undefined;
}

/** An `events/subscribe` request, as the MCP events extension writes one. */
export interface EventSubscribeRequest {
  readonly name: string;
  readonly arguments?: Readonly<Record<string, unknown>> | undefined;
  readonly delivery: { readonly mode: "webhook"; readonly url: string; readonly secret: string };
  readonly ttlMs?: number | null | undefined;
}

/** An `events/unsubscribe` request: the subscription's key, without the secret. */
export interface EventUnsubscribeRequest {
  readonly name: string;
  readonly arguments?: Readonly<Record<string, unknown>> | undefined;
  readonly delivery: { readonly mode: "webhook"; readonly url: string };
}

/** What a catalog grants for `events/subscribe`. */
export interface EventGrant {
  readonly id: string;
  readonly refreshBefore: string | null;
  readonly cursor: string | null;
  readonly truncated?: boolean | undefined;
}

/**
 * Events a server reads on each request, for {@link eventCatalog}: events another system
 * delivers itself, such as a proxied remote MCP server's. `list` returns those the current
 * request is served. `subscribe` and `unsubscribe` answer for an event the catalog serves, and
 * return `undefined` for any other, without listing.
 */
export interface EventCatalog<R = never> {
  readonly list: Effect.Effect<ReadonlyArray<CatalogEvent>, McpSchema.McpErrorBase, R>;
  readonly subscribe: (
    request: EventSubscribeRequest,
  ) => Effect.Effect<EventGrant | undefined, McpSchema.McpErrorBase, R>;
  readonly unsubscribe: (
    request: EventUnsubscribeRequest,
  ) => Effect.Effect<true | undefined, McpSchema.McpErrorBase, R>;
}

interface RegisteredEventCatalog {
  readonly list: Effect.Effect<ReadonlyArray<CatalogEvent>, McpSchema.McpErrorBase>;
  readonly subscribe: (
    request: EventSubscribeRequest,
  ) => Effect.Effect<EventGrant | undefined, McpSchema.McpErrorBase>;
  readonly unsubscribe: (
    request: EventUnsubscribeRequest,
  ) => Effect.Effect<true | undefined, McpSchema.McpErrorBase>;
}

/**
 * Serve events the server reads on each request, beside those registered with {@link events},
 * with the rules of {@link toolCatalog}: registered events come first and keep their names (a
 * catalog event of the same name is left out), catalogs are asked in order, `events/subscribe`
 * and `events/unsubscribe` never list, and all run in the request, after Effect has admitted it.
 * Registered events are delivered by Executor; a catalog's are subscribed to through it.
 */
export const eventCatalog = <R>(
  catalog: EventCatalog<R>,
): Layer.Layer<never, never, ToolCatalogs | Exclude<R, RequestServices>> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const catalogs = yield* ToolCatalogs;
      const services = yield* resident<Exclude<R, RequestServices>>();
      const provided = <A, E>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideContext(effect, services) as Effect.Effect<A, E>;
      catalogs.eventCatalogs.push({
        list: provided(catalog.list),
        subscribe: (request) => provided(catalog.subscribe(request)),
        unsubscribe: (request) => provided(catalog.unsubscribe(request)),
      });
    }),
  );

/** The MCP events extension's "not found" code, for an event the server does not serve. */
const EVENT_NOT_FOUND_CODE = -32011;

const EventsRequest = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  delivery: Schema.Struct({
    mode: Schema.Literal("webhook"),
    url: Schema.String,
    secret: Schema.optional(Schema.String),
  }),
  ttlMs: Schema.optional(Schema.NullOr(Schema.Number)),
});

/** What `events/list` lists for one event, in the MCP events extension's shape. */
const eventDefinition = (event: Events.Declared) => {
  const described = Events.describe(event);
  return {
    name: described.name,
    description: described.description,
    delivery: ["webhook"],
    inputSchema: described.filters,
    payloadSchema: described.payload,
  };
};

export const toolCatalog = <R>(
  catalog: ToolCatalog<R>,
): Layer.Layer<never, never, ToolCatalogs | Exclude<R, RequestServices>> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const catalogs = yield* ToolCatalogs;
      const services = yield* resident<Exclude<R, RequestServices>>();
      const provided = <A, E>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideContext(effect, services) as Effect.Effect<A, E>;
      const approval = catalog.approval;
      const describe = catalog.describe;
      catalogs.entries.push({
        name: catalog.name,
        list: provided(catalog.list),
        summaries: provided(
          describe === undefined ? catalog.list : (catalog.summaries ?? catalog.list),
        ),
        call: (name, args) => provided(catalog.call(name, args)),
        approval: (name, args) =>
          approval === undefined ? Effect.succeed(undefined) : provided(approval(name, args)),
        describe: describe === undefined ? undefined : (name) => provided(describe(name)),
      });
    }),
  );

const JsonRpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Union([Schema.String, Schema.Number]),
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeRequest = Schema.decodeUnknownOption(Schema.fromJsonString(JsonRpcRequest));

type Service = Base.McpServer["Service"];
type Replayed = (server: Service) => Effect.Effect<void, unknown, Scope.Scope>;
type Recorded =
  | { readonly kind: "tool"; readonly options: Parameters<Service["addTool"]>[0] }
  | { readonly kind: "resource"; readonly options: Parameters<Service["addResource"]>[0] }
  | { readonly kind: "template"; readonly options: Parameters<Service["addResourceTemplate"]>[0] }
  | { readonly kind: "prompt"; readonly options: Parameters<Service["addPrompt"]>[0] }
  | { readonly kind: "skill"; readonly replay: Replayed }
  | { readonly kind: "middleware"; readonly replay: Replayed };

const recorders = new WeakMap<object, Array<Recorded>>();

const unsupported = (member: string) =>
  Effect.die(
    new Error(
      `McpServer.${member} is not available while the app's registrations are recorded; it runs on the server built for each request`,
    ),
  );

const recorder = (recorded: Array<Recorded>): Service => {
  const record = (entry: Recorded) => Effect.sync(() => void recorded.push(entry));
  const of = <K extends Recorded["kind"]>(kind: K) =>
    recorded.flatMap((entry) => (entry.kind === kind && "options" in entry ? [entry.options] : []));
  const service = {
    get notifications(): never {
      throw new Error("McpServer.notifications is not available while registrations are recorded");
    },
    notifyElicitationComplete: () => unsupported("notifyElicitationComplete"),
    get tools() {
      return of("tool");
    },
    addTool: (options: Parameters<Service["addTool"]>[0]) =>
      Effect.andThen(
        Effect.sync(() => {
          if (!declarations.tools.includes(options.tool.name))
            declarations.tools.push(options.tool.name);
        }),
        record({ kind: "tool", options }),
      ),
    callTool: () => unsupported("callTool"),
    get resources() {
      return of("resource");
    },
    addResource: (options: Parameters<Service["addResource"]>[0]) =>
      record({ kind: "resource", options }),
    get resourceTemplates() {
      return of("template");
    },
    addResourceTemplate: (options: Parameters<Service["addResourceTemplate"]>[0]) =>
      record({ kind: "template", options }),
    findResource: () => unsupported("findResource"),
    get prompts() {
      return of("prompt");
    },
    addPrompt: (options: Parameters<Service["addPrompt"]>[0]) =>
      record({ kind: "prompt", options }),
    getPromptResult: () => unsupported("getPromptResult"),
    completion: () => unsupported("completion"),
  };
  const made = Base.McpServer.of(service as unknown as Service);
  recorders.set(made, recorded);
  return made;
};

const recordedOn = (server: Service) => recorders.get(server);

const longestRefusal = 300;
const longestSkillUri = 200;

/** The servers on which one of the app's own skills is registered, not only recorded. */
const servingOwnSkill = new WeakSet<Service>();

/** Leaves out a skill Effect refuses, so the app's tools and its other skills are still served. */
const orLeftOut = (
  uri: string | undefined,
  fresh: Service,
  register: Effect.Effect<void, unknown, Scope.Scope>,
) =>
  Effect.matchEffect(
    uri === undefined ? Effect.fail(new Error("it is registered without a uri")) : register,
    {
      onSuccess: () => Effect.sync(() => void servingOwnSkill.add(fresh)),
      onFailure: (error) => {
        const said = error instanceof Error ? error.message : String(error);
        const refused = {
          uri: (uri ?? "a skill without a uri").slice(0, longestSkillUri),
          reason: said.replace(`Skill ${uri}: `, "").slice(0, longestRefusal),
        };
        const known = refusedSkills.some(
          (earlier) => earlier.uri === refused.uri && earlier.reason === refused.reason,
        );
        if (known) return Effect.void;
        refusedSkills.push(refused);
        return Effect.logWarning(
          "A skill the app registers is left out; its tools and its other skills stand",
          refused,
        );
      },
    },
  );

const replayLater = (
  kind: "skill" | "middleware",
  build: Effect.Effect<void, unknown, Base.McpServer | Scope.Scope>,
  uri?: string,
) =>
  Effect.gen(function* () {
    const server = yield* Base.McpServer;
    const recorded = recordedOn(server);
    const context = yield* resident<never>();
    if (recorded === undefined) return yield* build;
    const replayed: Replayed = (fresh) =>
      Effect.provideContext(build, Context.add(context, Base.McpServer, fresh)) as Effect.Effect<
        void,
        unknown,
        Scope.Scope
      >;
    recorded.push({
      kind,
      replay: kind === "skill" ? (fresh) => orLeftOut(uri, fresh, replayed(fresh)) : replayed,
    });
  });

const skillUri = (first: unknown, registration: unknown) => {
  const uri = (registration ?? first) as { readonly uri?: unknown } | null | undefined;
  return typeof uri?.uri === "string" ? uri.uri : undefined;
};

/** Effect's `McpServer.registerSkill`; under `apps`' server it is replayed on each request's server. */
export const registerSkill: typeof Base.registerSkill = ((first: never, registration?: never) =>
  replayLater(
    "skill",
    (registration === undefined
      ? Base.registerSkill(first)
      : Base.registerSkill(first, registration)) as never,
    skillUri(first, registration),
  )) as typeof Base.registerSkill;

/** Effect's `McpServer.skill`; under `apps`' server it is replayed on each request's server. */
export const skill: typeof Base.skill = ((first: never, registration?: never) =>
  Layer.effectDiscard(
    replayLater(
      "skill",
      Layer.build(
        registration === undefined ? Base.skill(first) : Base.skill(first, registration),
      ) as never,
      skillUri(first, registration),
    ),
  )) as typeof Base.skill;

const globalLayer = (made: { readonly layerGlobal: Layer.Layer<never, unknown, unknown> }) =>
  Layer.effectDiscard(replayLater("middleware", Layer.build(made.layerGlobal) as never));

type AnyMiddleware = Base.Middleware<{
  provides: unknown;
  error: McpSchema.McpErrorBase;
  requires: unknown;
  layerError: unknown;
  layerRequires: unknown;
}>;

const wrapped = (made: AnyMiddleware): AnyMiddleware =>
  Object.assign(Object.create(Object.getPrototypeOf(made) as object) as AnyMiddleware, made, {
    layerGlobal: globalLayer(made as never),
    combine: (other: AnyMiddleware) => wrapped(made.combine(other as never) as never),
  });

const madeOf =
  (make: (fn: never, options?: never) => unknown) =>
  (fn: never, options?: { readonly global?: boolean | undefined }) => {
    const made = make(fn) as AnyMiddleware;
    return options?.global === true ? globalLayer(made as never) : wrapped(made);
  };

/**
 * Effect's `McpServer.middleware`. A global middleware is replayed on each
 * request's server under `apps`' `layerHttpRequestScoped`, and registered as
 * Effect registers it otherwise.
 */
export const middleware: typeof Base.middleware = function (
  this: unknown,
  ...args: ReadonlyArray<unknown>
) {
  const make = madeOf(Base.middleware as never);
  return args.length === 0 ? make : make(args[0] as never, args[1] as never);
} as unknown as typeof Base.middleware;

/** Effect's `McpServer.visibility`, with a global check replayed as `middleware` is. */
export const visibility: typeof Base.visibility = ((
  check: never,
  options?: { readonly global?: boolean },
) => madeOf(Base.visibility as never)(check, options)) as unknown as typeof Base.visibility;

const knownMethods = new Set([
  "tools/list",
  "tools/call",
  "prompts/list",
  "prompts/get",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "resources/directory/read",
  "skills/list",
  "skills/get",
  "completion/complete",
  "server/discover",
]);

/** Whether a request of `method` is answered with the app's skills, recorded or from a catalog. */
const servesSkills = (method: string) =>
  !knownMethods.has(method) ||
  method.startsWith("skills/") ||
  method.startsWith("resources/") ||
  method === "server/discover";

const replayedFor = (
  recorded: ReadonlyArray<Recorded>,
  method: string,
  name: string,
): ReadonlyArray<Recorded> => {
  if (!knownMethods.has(method)) return recorded;
  const first = new Set<Recorded["kind"]>();
  return recorded.filter((entry) => {
    switch (entry.kind) {
      case "middleware":
        return true;
      case "skill":
        return servesSkills(method);
      case "tool":
        if (method === "tools/list") return true;
        if (method === "tools/call") return entry.options.tool.name === name;
        break;
      case "prompt":
        if (method === "prompts/list" || method === "completion/complete") return true;
        if (method === "prompts/get") return entry.options.prompt.name === name;
        break;
      case "resource":
      case "template":
        if (method.startsWith("resources/") || method === "completion/complete") return true;
        break;
    }
    if (method !== "server/discover" || first.has(entry.kind)) return false;
    first.add(entry.kind);
    return true;
  });
};

const replay = (server: Service, recorded: ReadonlyArray<Recorded>) =>
  Effect.forEach(
    recorded,
    (entry) => {
      switch (entry.kind) {
        case "tool":
          return server.addTool(entry.options);
        case "resource":
          return server.addResource(entry.options);
        case "template":
          return server.addResourceTemplate(entry.options);
        case "prompt":
          return server.addPrompt(entry.options);
        case "skill":
        case "middleware":
          return entry.replay(server);
      }
    },
    { discard: true },
  );

const AnsweredResult = Schema.fromJsonString(
  Schema.Struct({ result: Schema.Record(Schema.String, Schema.Unknown) }),
);

const answeredWithResult = (response: HttpServerResponse.HttpServerResponse) =>
  response.status !== 200 || response.body._tag !== "Uint8Array"
    ? Effect.succeed(false)
    : Schema.decodeUnknownEffect(AnsweredResult)(new TextDecoder().decode(response.body.body)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );

/** The `server/discover` answer with the events capability: the server lists its events. */
const withEventsCapability = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.gen(function* () {
    if (response.status !== 200 || response.body._tag !== "Uint8Array") return response;
    const answer = JSON.parse(new TextDecoder().decode(response.body.body)) as {
      result?: { capabilities?: Record<string, unknown> };
    };
    if (answer.result === undefined) return response;
    answer.result.capabilities = { ...answer.result.capabilities, events: {} };
    return yield* HttpServerResponse.json(answer);
  });

const DISCOVER_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/**
 * A `server/discover` answer with a part's instructions and icons, rewritten where Effect wrote
 * the response's own, so the app answers discovery once instead of building a server again.
 * Effect writes both at `result.instructions` and, encoded, at its server info in `_meta`;
 * `docs/mcp-server-catalog.md` pins that shape.
 */
const withDiscoverInstructions = (
  response: HttpServerResponse.HttpServerResponse,
  details: {
    readonly instructions: string;
    readonly icons: ReadonlyArray<McpSchema.Icon> | undefined;
  },
) =>
  Effect.gen(function* () {
    if (response.status !== 200 || response.body._tag !== "Uint8Array") return response;
    const answer = JSON.parse(new TextDecoder().decode(response.body.body)) as {
      result?: { instructions?: string; _meta?: Record<string, unknown> };
    };
    const result = answer.result;
    if (result === undefined) return response;
    result.instructions = details.instructions;
    const encoded = result._meta?.[DISCOVER_SERVER_INFO];
    if (Predicate.isReadonlyObject(encoded)) {
      const serverInfo = encoded as {
        instructions?: string;
        icons?: ReadonlyArray<McpSchema.Icon>;
      };
      serverInfo.instructions = details.instructions;
      if (details.icons !== undefined) serverInfo.icons = details.icons;
    }
    return yield* HttpServerResponse.json(answer);
  });

const AnsweredUnknownMethod = Schema.fromJsonString(
  Schema.Struct({ error: Schema.Struct({ code: Schema.Literal(-32601) }) }),
);

const summarised = (tool: McpSchema.Tool) =>
  new McpSchema.Tool({
    name: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    ...(tool.description === undefined ? {} : { description: tool.description }),
    ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    ...(tool.icons === undefined ? {} : { icons: tool.icons }),
    inputSchema: { type: "object" },
    _meta: { ...tool._meta, [DESCRIBE_META]: "per-tool" },
  });

const answeredUnknownMethod = (response: HttpServerResponse.HttpServerResponse) =>
  (response.status !== 200 && response.status !== 404) || response.body._tag !== "Uint8Array"
    ? Effect.succeed(false)
    : Schema.decodeUnknownEffect(AnsweredUnknownMethod)(
        new TextDecoder().decode(response.body.body),
      ).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );

/**
 * The listed `_meta` key of a marker tool, `<prefix>.unavailable`, that names a part whose
 * listing failed for this caller, with its kind. Only Executor's own listings get one; it is
 * never stored, searchable or callable.
 */
export const UNAVAILABLE_META = "io.executor/unavailable" as const;

const CALLER_REQUIRED_ERROR_CODE = -32001;

const markerName = (part: { readonly prefix: string | null }) =>
  `${part.prefix ?? "apps"}.unavailable`;

const withoutUnavailableMeta = (tool: McpSchema.Tool) => {
  if (tool._meta === undefined || !(UNAVAILABLE_META in tool._meta)) return tool;
  const { [UNAVAILABLE_META]: _marker, ...kept } = tool._meta;
  return new McpSchema.Tool({
    ...tool,
    _meta: Object.keys(kept).length === 0 ? undefined : kept,
  });
};

interface UnavailablePart {
  readonly prefix: string | null;
  readonly kind: string;
  readonly message: string;
}

const PartFailure = Schema.Struct({
  prefix: Schema.NullOr(Schema.String),
  kind: Schema.String,
});

const unavailableMessageLength = 300;

/**
 * A part's listing that dies, as that part's failure: the defect is logged with its cause, and
 * the part is refused with a message written here, never the defect's text, so the other parts
 * are still listed as for any other failure.
 */
const defectAsFailure =
  (what: string, named: string) =>
  <A>(list: Effect.Effect<A, McpSchema.McpErrorBase>) =>
    list.pipe(
      Effect.catchDefect((defect) =>
        Effect.andThen(
          Effect.logError(
            `The ${what} catalog ${named} failed with a defect; the others are listed`,
            Cause.die(defect),
          ),
          Effect.fail(
            new McpSchema.McpErrorBase({
              code: McpSchema.INTERNAL_ERROR_CODE,
              message: `The ${what}s named ${named} did not list`,
            }),
          ),
        ),
      ),
    );

const listedApart = <C, A>(
  catalogs: ReadonlyArray<C>,
  list: (catalog: C) => Effect.Effect<ReadonlyArray<A>, McpSchema.McpErrorBase>,
  what: string,
) =>
  Effect.gen(function* () {
    const answers = yield* Effect.forEach(
      catalogs,
      (catalog, index) =>
        Effect.result(list(catalog).pipe(defectAsFailure(what, `catalog-${index + 1}`))),
      { concurrency: "unbounded" },
    );
    const failures = answers.flatMap((answer) =>
      answer._tag === "Failure" ? [answer.failure] : [],
    );
    const callerRequired = failures.find((failure) => failure.code === CALLER_REQUIRED_ERROR_CODE);
    if (callerRequired !== undefined) return yield* Effect.fail(callerRequired);
    const [first] = failures;
    if (first !== undefined && failures.length === answers.length) return yield* Effect.fail(first);
    for (const failure of failures)
      yield* Effect.logWarning(
        `One of the app's ${what} catalogs did not list; the others are listed`,
        { message: failure.message.slice(0, unavailableMessageLength) },
      );
    return answers.flatMap((answer) => (answer._tag === "Success" ? answer.success : []));
  });

const unavailablePart = (error: McpSchema.McpErrorBase, named: string): UnavailablePart =>
  Option.match(Schema.decodeUnknownOption(PartFailure)(error.data), {
    onNone: () => ({
      prefix: named,
      kind: "failed",
      message: `The tools named ${named} did not list`,
    }),
    onSome: (data) => ({
      prefix: data.prefix,
      kind: data.kind,
      message:
        error.message.length <= unavailableMessageLength
          ? error.message
          : `${error.message.slice(0, unavailableMessageLength)}…`,
    }),
  });

const decodeCallContext = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.String,
      via: Schema.String,
      readsUnavailableParts: Schema.optional(Schema.Boolean),
    }),
  ),
);

const neverServed = Effect.fail(new McpSchema.InternalError({ message: "Never served" }));
const neverRead = Effect.fail(new McpSchema.InternalError({ message: "Never served" }));

const hidden = (name: string) => new McpSchema.Tool({ name, inputSchema: { type: "object" } });

/** Every path an MCP server in this bundle is mounted at, for `describe()`. */
export const declarations: {
  readonly paths: Array<string>;
  readonly tools: Array<string>;
} = {
  paths: [],
  tools: [],
};

/**
 * The tool a member is listed in place of the tools an account they have not linked would
 * give them. It answers the secure link where they link it, and goes away once they have.
 */
export const CONNECT_TOOL = "connect" as const;

const accountsNamed = (unlinked: ReadonlyArray<Accounts.Unlinked>) =>
  unlinked.map((account) => account.name).join(", ");

const connectTool = (
  unlinked: ReadonlyArray<Accounts.Unlinked>,
  app: string,
  about: string | undefined,
) => {
  const describedApp = about === undefined || about.trim() === "" ? "" : ` ${about.trim()}`;
  const single = unlinked.length === 1 ? unlinked[0] : undefined;
  return new McpSchema.Tool({
    name: CONNECT_TOOL,
    description:
      single !== undefined
        ? `Connect your own ${single.name} account to ${app}. Until you do, ${app}'s tools that act as you are not listed.${describedApp} Calling this returns a secure link where you connect the account yourself; no credential passes through this call.`
        : `Connect one of your own accounts to ${app}: ${accountsNamed(unlinked)}. Until you do, ${app}'s tools that act as you through it are not listed.${describedApp} Calling this with the account's name returns a secure link where you connect it yourself; no credential passes through this call.`,
    inputSchema: (single !== undefined
      ? { type: "object", properties: {} }
      : {
          type: "object",
          properties: {
            account: { type: "string", enum: unlinked.map((account) => account.name) },
          },
          required: ["account"],
        }) as McpSchema.Tool["inputSchema"],
    annotations: { readOnlyHint: true },
  });
};

const connectAnswer = (
  unlinked: ReadonlyArray<Accounts.Unlinked>,
  app: string,
  args: Readonly<Record<string, unknown>>,
) => {
  const wanted =
    unlinked.length === 1 ? unlinked[0] : unlinked.find((account) => account.name === args.account);
  if (wanted === undefined)
    return McpSchema.CallToolResult.make({
      isError: true,
      content: [
        McpSchema.TextContent.make({
          type: "text",
          text: `${typeof args.account === "string" ? args.account : "That"} is not an account ${app} still needs connected`,
        }),
      ],
    });
  return McpSchema.CallToolResult.make({
    content: [
      McpSchema.TextContent.make({
        type: "text",
        text: `Open this link to connect your ${wanted.name} account to ${app}: ${wanted.url}. Once it is connected, this app's tools that act as you are listed.`,
      }),
    ],
    structuredContent: { account: wanted.name, url: wanted.url },
  });
};

/**
 * Effect's `layerHttpRequestScoped`, serving the catalogs registered with
 * {@link toolCatalog} as well. It accepts the same options. The app's
 * registrations are recorded once; each request gets Effect's own server,
 * built for it, with the registrations that request's method needs replayed
 * and the caller's catalog items added, so Effect writes every answer and runs
 * every handler with its request context and middleware.
 */
export const layerHttpRequestScoped = <
  const Protocols extends readonly [
    McpProtocol.ProtocolAdapter<
      McpProtocol.ProtocolVersion,
      McpProtocol.StatelessRuntimeDescriptor
    >,
    ...Array<
      McpProtocol.ProtocolAdapter<
        McpProtocol.ProtocolVersion,
        McpProtocol.StatelessRuntimeDescriptor
      >
    >,
  ],
>(
  options: Omit<Parameters<typeof Base.layerHttpRequestScoped<Protocols>>[0], "registrations">,
) => {
  if (!declarations.paths.includes(options.path)) declarations.paths.push(options.path);
  const catalogsLayer = Layer.sync(ToolCatalogs, () => ({
    entries: [],
    prompts: [],
    instructions: [],
    resources: [],
    skills: [],
    prefixes: [],
    events: [],
    eventCatalogs: [],
  }));
  const recorderLayer = Layer.sync(Base.McpServer, () => recorder([]));
  const route = Layer.effectDiscard(
    Effect.gen(function* () {
      const {
        entries,
        prompts,
        instructions,
        resources: resourceCatalogs,
        skills: skillCatalogs,
        events: registeredEvents,
        eventCatalogs,
      } = yield* ToolCatalogs;
      const recorded = recordedOn(yield* Base.McpServer);
      if (recorded === undefined)
        return yield* Effect.die(
          new Error("apps' McpServer.layerHttpRequestScoped was built without its recorder"),
        );
      const recordsResource = (entry: Recorded) =>
        entry.kind === "resource" || entry.kind === "template";
      const declaresUserAccounts = Accounts.declarations.some(
        (declaration) => declaration.owner === "user",
      );
      const connectingApp =
        (options as { readonly title?: string | undefined }).title ?? options.name;
      /**
       * What every request gets: the app's own registrations, replayed, and one hidden item per
       * catalog that holds something, so Effect still declares each capability. None of it is the
       * caller's, so one transport built with it answers every request whose answer the caller's
       * own catalogs do not change. A request a catalog answers builds its own, as before.
       */
      const replayStatic = (server: Service) =>
        Effect.gen(function* () {
          yield* replay(server, recorded);
          if (entries.length > 0 && !recorded.some((entry) => entry.kind === "tool"))
            yield* server.addTool({
              tool: hidden("apps.catalog-presence"),
              annotations: Context.make(McpSchema.EnabledWhen, () => false),
              handle: () => neverServed,
            });
          if (prompts.length > 0 && !recorded.some((entry) => entry.kind === "prompt"))
            yield* server.addPrompt({
              prompt: new McpSchema.Prompt({ name: "apps.catalog-presence" }),
              annotations: Context.make(McpSchema.EnabledWhen, () => false),
              completions: {},
              handle: () => neverServed,
            });
          if (resourceCatalogs.length > 0 && !recorded.some(recordsResource))
            yield* server.addResource({
              resource: new McpSchema.Resource({
                uri: "apps-catalog:presence",
                name: "apps.catalog-presence",
              }),
              annotations: Context.make(McpSchema.EnabledWhen, () => false),
              handle: neverRead,
            });
          if (skillCatalogs.length > 0 && !servingOwnSkill.has(server))
            yield* Base.registerSkill({
              ...placeholderSkill("apps-catalog://presence/SKILL.md"),
              annotations: Context.make(McpSchema.EnabledWhen, () => false),
            }).pipe(Effect.orDie);
        });
      const transport = (
        served: Effect.Effect<void, unknown, Base.McpServer | Scope.Scope>,
        servedOptions: typeof options,
        scope: Scope.Scope,
      ) =>
        Effect.gen(function* () {
          const built = yield* Layer.buildWithMemoMap(
            Layer.effectDiscard(served).pipe(
              Layer.provideMerge(Base.layerHttpRequestScoped(servedOptions)),
              Layer.provideMerge(HttpRouter.layer),
            ) as unknown as Layer.Layer<HttpRouter.HttpRouter>,
            yield* Layer.makeMemoMap,
            scope,
          );
          return built as unknown as Context.Context<HttpRouter.HttpRouter | Base.McpServer>;
        });
      /**
       * The one transport every request that the caller's own catalogs do not change is answered
       * by. It is built on the first such request, when the app's registrations are complete, into
       * this layer's scope so it outlives the request; nothing is awaited across requests, so a
       * request that finds none builds its own and a dropped invocation strands no later one.
       */
      const baseScope = yield* Effect.scope;
      let base: Context.Context<HttpRouter.HttpRouter | Base.McpServer> | undefined;
      const baseTransport = () =>
        base === undefined
          ? transport(
              Effect.flatMap(Base.McpServer, (server) => replayStatic(server)),
              options,
              baseScope,
            ).pipe(Effect.tap((built) => Effect.sync(() => void (base = built))))
          : Effect.succeed(base);
      const router = yield* HttpRouter.HttpRouter;
      yield* router.add(
        "*",
        options.path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const body = request.method === "POST" ? yield* request.text : "";
          const message = decodeRequest(body);
          const method = Option.isSome(message) ? message.value.method : "";
          const params = Option.isSome(message) ? (message.value.params ?? {}) : {};
          const name = typeof params.name === "string" ? params.name : "";
          const recordedTools = new Set(
            recorded.flatMap((entry) => (entry.kind === "tool" ? [entry.options.tool.name] : [])),
          );
          const recordedPrompts = new Set(
            recorded.flatMap((entry) =>
              entry.kind === "prompt" ? [entry.options.prompt.name] : [],
            ),
          );
          const replayed = replayedFor(recorded, method, name);
          const listsTools =
            (entries.length > 0 || declaresUserAccounts) && method === "tools/list";
          const connectNow =
            declaresUserAccounts && method === "tools/call" && name === CONNECT_TOOL
              ? yield* Accounts.callerUnlinked
              : [];
          const callContext = decodeCallContext(request.headers[CALL_HEADER] ?? "");
          const executorListing = Option.match(callContext, {
            onNone: () => false,
            onSome: (call) => call.kind === "internal" || call.kind === "mcp",
          });
          const marksUnavailableParts =
            executorListing &&
            Option.match(callContext, {
              onNone: () => false,
              onSome: (call) => call.readsUnavailableParts === true,
            });
          const listsPrompts = prompts.length > 0 && method === "prompts/list";
          const listsResources = resourceCatalogs.length > 0 && method === "resources/list";
          const listsTemplates =
            resourceCatalogs.length > 0 && method === "resources/templates/list";
          const requestedUri = typeof params.uri === "string" ? params.uri : "";
          const listsSkills =
            skillCatalogs.length > 0 &&
            (method === "skills/list" || method === "resources/directory/read");
          const readsSkill =
            skillCatalogs.length > 0 &&
            requestedUri !== "" &&
            (method === "skills/get" ||
              (method === "resources/read" && requestedUri.startsWith("skill://")));
          const referenced =
            method === "completion/complete" && Predicate.isReadonlyObject(params.ref)
              ? params.ref
              : undefined;
          const referencedPrompt =
            referenced !== undefined &&
            referenced.type === "ref/prompt" &&
            typeof referenced.name === "string"
              ? referenced.name
              : "";
          const found: {
            tools?: ReadonlyArray<McpSchema.Tool>;
            prompts?: ReadonlyArray<McpSchema.Prompt>;
            resources?: ReadonlyArray<McpSchema.Resource>;
            templates?: ReadonlyArray<McpSchema.ResourceTemplate>;
            skills?: ReadonlyArray<Base.SkillOptions>;
            unavailable?: ReadonlyArray<UnavailablePart>;
            unlinked?: ReadonlyArray<Accounts.Unlinked>;
          } = {};
          let skillRefusal: McpSchema.InternalError | undefined;
          const lister = Base.visibility(() =>
            Effect.gen(function* () {
              if (listsTools) {
                if (declaresUserAccounts) found.unlinked = yield* Accounts.callerUnlinked;
                const summarising = (entry: RegisteredCatalog) =>
                  entry.describe !== undefined && executorListing;
                const listed = yield* Effect.forEach(
                  entries,
                  (entry, index) =>
                    (summarising(entry) ? entry.summaries : entry.list).pipe(
                      defectAsFailure("tool", entry.name ?? `catalog-${index + 1}`),
                      Effect.map((tools) => ({
                        tools: summarising(entry) ? tools.map(summarised) : tools,
                        unavailable: [] as Array<UnavailablePart>,
                      })),
                      Effect.catch((error) =>
                        error.code === CALLER_REQUIRED_ERROR_CODE
                          ? Effect.fail(error)
                          : Effect.succeed({
                              tools: [] as ReadonlyArray<McpSchema.Tool>,
                              unavailable: [
                                unavailablePart(error, entry.name ?? `catalog-${index + 1}`),
                              ],
                              error,
                            }),
                      ),
                    ),
                  { concurrency: "unbounded" },
                );
                const firstFailure = listed.find((part) => "error" in part);
                const nothingElseListed =
                  recordedTools.size === 0 && listed.every((part) => "error" in part);
                const unmarkable = executorListing && !marksUnavailableParts;
                if (
                  firstFailure !== undefined &&
                  "error" in firstFailure &&
                  (nothingElseListed || unmarkable)
                )
                  return yield* Effect.fail(firstFailure.error);
                found.tools = listed.flatMap((part) => part.tools);
                found.unavailable = listed.flatMap((part) => part.unavailable);
              }
              if (listsPrompts)
                found.prompts = yield* listedApart(prompts, (entry) => entry.list, "prompt");
              if (listsResources)
                found.resources = yield* listedApart(
                  resourceCatalogs,
                  (entry) => entry.list,
                  "resource",
                );
              if (listsTemplates)
                found.templates = yield* listedApart(
                  resourceCatalogs,
                  (entry) => entry.templates,
                  "resource template",
                );
              if (listsSkills)
                found.skills = yield* listedApart(skillCatalogs, (entry) => entry.list, "skill");
              if (readsSkill) {
                for (const entry of skillCatalogs) {
                  const answered = yield* entry.read(requestedUri).pipe(
                    Effect.catch((error) =>
                      Effect.sync(() => {
                        skillRefusal = error;
                        return undefined;
                      }),
                    ),
                  );
                  if (skillRefusal !== undefined) break;
                  if (answered !== undefined) {
                    found.skills = [answered];
                    break;
                  }
                }
              }
              return false;
            }),
          );
          const registrations = (
            listing: { readonly tools: ReadonlyArray<McpSchema.Tool> } | undefined,
            promptListing: { readonly prompts: ReadonlyArray<McpSchema.Prompt> } | undefined,
            listingFirst: boolean,
            replayBase = true,
          ) =>
            Effect.gen(function* () {
              const server = yield* Base.McpServer;
              const connecting =
                listing !== undefined && (found.unlinked?.length ?? 0) > 0
                  ? (found.unlinked ?? [])
                  : connectNow;
              const shown =
                connecting.length > 0
                  ? replayed.filter(
                      (entry) =>
                        !(entry.kind === "tool" && entry.options.tool.name === CONNECT_TOOL),
                    )
                  : replayed;
              if (replayBase) yield* replay(server, shown);
              let served = !replayBase || shown.some((entry) => entry.kind === "tool");
              const register = (options: Parameters<Service["addTool"]>[0]) =>
                Effect.andThen(
                  server.addTool(options),
                  Effect.sync(() => void (served = true)),
                );
              if (listingFirst && listsTools) {
                const gated = yield* Layer.build(lister.layer);
                yield* register({
                  tool: hidden("apps.catalog-listing"),
                  annotations: Context.empty(),
                  services: gated as Context.Context<never>,
                  handle: () => neverServed,
                });
              }
              const markers =
                listing !== undefined && marksUnavailableParts ? (found.unavailable ?? []) : [];
              if (listing !== undefined) {
                const taken = new Set([
                  ...recordedTools,
                  ...(replayBase ? [] : server.tools.map((entry) => entry.tool.name)),
                  ...markers.map(markerName),
                  ...(connecting.length > 0 ? [CONNECT_TOOL] : []),
                ]);
                for (const listedTool of listing.tools) {
                  const tool = withoutUnavailableMeta(listedTool);
                  if (taken.has(tool.name)) {
                    yield* Effect.logWarning(
                      `Left out a catalog tool whose name is taken: ${tool.name}`,
                    );
                    continue;
                  }
                  taken.add(tool.name);
                  yield* register({
                    tool,
                    annotations: Context.empty(),
                    handle: () => neverServed,
                  });
                }
              }
              if (listing !== undefined && connecting.length > 0)
                yield* register({
                  tool: connectTool(connecting, connectingApp, options.instructions),
                  annotations: Context.empty(),
                  handle: () => neverServed,
                });
              if (connectNow.length > 0)
                yield* register({
                  tool: connectTool(connectNow, connectingApp, options.instructions),
                  annotations: Context.empty(),
                  handle: () =>
                    Effect.succeed(
                      connectAnswer(
                        connectNow,
                        connectingApp,
                        Predicate.isReadonlyObject(params.arguments)
                          ? (params.arguments as Readonly<Record<string, unknown>>)
                          : {},
                      ),
                    ),
                });
              for (const part of markers)
                yield* register({
                  tool: new McpSchema.Tool({
                    name: markerName(part),
                    description: part.message,
                    inputSchema: { type: "object" },
                    _meta: { [UNAVAILABLE_META]: { prefix: part.prefix, kind: part.kind } },
                  }),
                  annotations: Context.empty(),
                  handle: () => neverServed,
                });
              if (
                entries.length > 0 &&
                method === "tools/call" &&
                name !== "" &&
                !recordedTools.has(name) &&
                connectNow.length === 0
              ) {
                const args = Predicate.isReadonlyObject(params.arguments)
                  ? (params.arguments as Readonly<Record<string, unknown>>)
                  : {};
                let answer: McpSchema.CallToolResult | McpSchema.InputRequired | undefined;
                let failure: McpSchema.InternalError | McpSchema.InvalidParams | undefined;
                const owned = Base.visibility(() =>
                  Effect.gen(function* () {
                    for (const entry of entries) {
                      const answered = yield* entry
                        .call(name, args)
                        .pipe(Effect.catch((error) => Effect.sync(() => void (failure = error))));
                      if (failure !== undefined) return true;
                      if (answered !== undefined) {
                        answer = answered;
                        return true;
                      }
                    }
                    return false;
                  }),
                );
                const gated = yield* Layer.build(owned.layer);
                yield* register({
                  tool: hidden(name),
                  annotations: Context.empty(),
                  services: gated as Context.Context<never>,
                  handle: () =>
                    failure !== undefined
                      ? Effect.fail(failure)
                      : answer === undefined
                        ? Effect.fail(
                            new McpSchema.InternalError({ message: `Tool '${name}' not found` }),
                          )
                        : Effect.succeed(answer),
                });
              }
              if (prompts.length > 0) {
                let promptServed = !replayBase || replayed.some((entry) => entry.kind === "prompt");
                const addPrompt = (options: Parameters<Service["addPrompt"]>[0]) =>
                  Effect.andThen(
                    server.addPrompt(options),
                    Effect.sync(() => void (promptServed = true)),
                  );
                const neverPrompted = () => neverServed;
                if (listingFirst && listsPrompts) {
                  const gated = yield* Layer.build(lister.layer);
                  yield* addPrompt({
                    prompt: new McpSchema.Prompt({ name: "apps.catalog-listing" }),
                    annotations: Context.empty(),
                    services: gated as Context.Context<never>,
                    completions: {},
                    handle: neverPrompted,
                  });
                }
                if (promptListing !== undefined) {
                  const taken = new Set([
                    ...recordedPrompts,
                    ...(replayBase ? [] : server.prompts.map((entry) => entry.prompt.name)),
                  ]);
                  for (const prompt of promptListing.prompts) {
                    if (taken.has(prompt.name)) {
                      yield* Effect.logWarning(
                        `Left out a catalog prompt whose name is taken: ${prompt.name}`,
                      );
                      continue;
                    }
                    taken.add(prompt.name);
                    yield* addPrompt({
                      prompt,
                      annotations: Context.empty(),
                      completions: {},
                      handle: neverPrompted,
                    });
                  }
                }
                const promptName = method === "prompts/get" ? name : referencedPrompt;
                if (promptName !== "" && !recordedPrompts.has(promptName)) {
                  const promptArgs = Predicate.isReadonlyObject(params.arguments)
                    ? (params.arguments as Readonly<Record<string, string>>)
                    : {};
                  const argument = Predicate.isReadonlyObject(params.argument)
                    ? (params.argument as { readonly name: string; readonly value: string })
                    : { name: "", value: "" };
                  const context = Predicate.isReadonlyObject(params.context)
                    ? (params.context as { readonly arguments?: Readonly<Record<string, string>> })
                    : undefined;
                  let built: McpSchema.GetPromptResult | undefined;
                  let offered: McpSchema.CompleteResult | undefined;
                  let refusal: McpSchema.InternalError | McpSchema.InvalidParams | undefined;
                  const kept = (error: McpSchema.InternalError | McpSchema.InvalidParams) =>
                    Effect.sync(() => {
                      refusal = error;
                      return undefined;
                    });
                  const owned = Base.visibility(() =>
                    Effect.gen(function* () {
                      for (const entry of prompts) {
                        if (method === "prompts/get") {
                          const answered = yield* entry
                            .get(promptName, promptArgs)
                            .pipe(Effect.catch(kept));
                          if (refusal !== undefined) return true;
                          if (answered !== undefined) {
                            built = answered;
                            return true;
                          }
                        } else {
                          const answered = yield* entry
                            .complete(promptName, argument, context)
                            .pipe(Effect.catch(kept));
                          if (refusal !== undefined) return true;
                          if (answered !== undefined) {
                            offered = answered;
                            return true;
                          }
                        }
                      }
                      return false;
                    }),
                  );
                  const gated = yield* Layer.build(owned.layer);
                  yield* addPrompt({
                    prompt: new McpSchema.Prompt({
                      name: promptName,
                      ...(argument.name === "" ? {} : { arguments: [{ name: argument.name }] }),
                    }),
                    annotations: Context.empty(),
                    services: gated as Context.Context<never>,
                    completions:
                      argument.name === ""
                        ? {}
                        : {
                            [argument.name]: () =>
                              Effect.suspend(() =>
                                refusal !== undefined
                                  ? Effect.fail(
                                      refusal._tag === "InternalError"
                                        ? refusal
                                        : new McpSchema.InternalError({ message: refusal.message }),
                                    )
                                  : offered === undefined
                                    ? Effect.fail(
                                        new McpSchema.InternalError({ message: "Not offered" }),
                                      )
                                    : Effect.succeed(offered),
                              ),
                          },
                    handle: () =>
                      Effect.suspend(() =>
                        refusal !== undefined
                          ? Effect.fail(refusal)
                          : built === undefined
                            ? Effect.fail(
                                new McpSchema.InternalError({
                                  message: `Prompt '${promptName}' not found`,
                                }),
                              )
                            : Effect.succeed(built),
                      ),
                  });
                }
                if (!promptServed)
                  yield* server.addPrompt({
                    prompt: new McpSchema.Prompt({ name: "apps.catalog-presence" }),
                    annotations: Context.make(McpSchema.EnabledWhen, () => false),
                    completions: {},
                    handle: neverPrompted,
                  });
              }
              if (resourceCatalogs.length > 0) {
                let resourceServed =
                  !replayBase ||
                  replayed.some((entry) => entry.kind === "resource" || entry.kind === "template");
                const addResource = (resourceOptions: Parameters<Service["addResource"]>[0]) =>
                  Effect.andThen(
                    server.addResource(resourceOptions),
                    Effect.sync(() => void (resourceServed = true)),
                  );
                const addTemplate = (
                  templateOptions: Parameters<Service["addResourceTemplate"]>[0],
                ) =>
                  Effect.andThen(
                    server.addResourceTemplate(templateOptions),
                    Effect.sync(() => void (resourceServed = true)),
                  );
                const servedUris = new Set(server.resources.map((entry) => entry.resource.uri));
                if (listingFirst && listsResources)
                  yield* addResource({
                    resource: new McpSchema.Resource({
                      uri: "apps-catalog:listing",
                      name: "apps.catalog-listing",
                    }),
                    annotations: Context.empty(),
                    services: (yield* Layer.build(lister.layer)) as Context.Context<never>,
                    handle: neverRead,
                  });
                if (listingFirst && listsTemplates)
                  yield* addTemplate({
                    template: new McpSchema.ResourceTemplate({
                      uriTemplate: "apps-catalog:listing/{never}",
                      name: "apps.catalog-listing",
                    }),
                    annotations: Context.empty(),
                    services: (yield* Layer.build(lister.layer)) as Context.Context<never>,
                    routerPath: "apps-catalog/listing",
                    completions: {},
                    handle: () => neverRead,
                  });
                if (!listingFirst && found.resources !== undefined)
                  for (const resource of found.resources) {
                    if (servedUris.has(resource.uri)) continue;
                    yield* addResource({
                      resource,
                      annotations: Context.empty(),
                      handle: neverRead,
                    });
                  }
                if (!listingFirst && found.templates !== undefined)
                  for (const [index, template] of found.templates.entries())
                    yield* addTemplate({
                      template,
                      annotations: Context.empty(),
                      routerPath: `apps-catalog/template-${index}`,
                      completions: {},
                      handle: () => neverRead,
                    });
                const uri = typeof params.uri === "string" ? params.uri : "";
                if (
                  method === "resources/read" &&
                  uri !== "" &&
                  !servedUris.has(uri) &&
                  !readsSkill
                ) {
                  let read: McpSchema.ReadResourceResult | undefined;
                  let refusal: McpSchema.InternalError | undefined;
                  const owned = Base.visibility(() =>
                    Effect.gen(function* () {
                      const claimed = (fresh: boolean) =>
                        Effect.filter(
                          resourceCatalogs,
                          (entry) =>
                            entry.owns === undefined
                              ? Effect.succeed(false)
                              : entry.owns(uri, fresh),
                          { concurrency: "unbounded" },
                        );
                      const kept = yield* claimed(false);
                      const claims = kept.length > 0 ? kept : yield* claimed(true);
                      if (claims.length > 1) {
                        refusal = new McpSchema.InternalError({
                          message: `${uri} is claimed by ${claims.map((entry) => entry.name).join(" and ")}, so neither reads it`,
                        });
                        return true;
                      }
                      const asked = resourceCatalogs.filter(
                        (entry) => entry.owns === undefined || claims.includes(entry),
                      );
                      for (const entry of asked) {
                        const answered = yield* entry.read(uri).pipe(
                          Effect.catch((error) =>
                            Effect.sync(() => {
                              refusal = error;
                              return undefined;
                            }),
                          ),
                        );
                        if (refusal !== undefined) return true;
                        if (answered !== undefined) {
                          read = answered;
                          return true;
                        }
                      }
                      return false;
                    }),
                  );
                  yield* addResource({
                    resource: new McpSchema.Resource({ uri, name: uri }),
                    annotations: Context.empty(),
                    services: (yield* Layer.build(owned.layer)) as Context.Context<never>,
                    handle: Effect.suspend(() =>
                      refusal !== undefined
                        ? Effect.fail(refusal)
                        : read === undefined
                          ? Effect.fail(
                              new McpSchema.InternalError({ message: `No resource at ${uri}` }),
                            )
                          : Effect.succeed(read),
                    ),
                  });
                }
                if (!resourceServed)
                  yield* server.addResource({
                    resource: new McpSchema.Resource({
                      uri: "apps-catalog:presence",
                      name: "apps.catalog-presence",
                    }),
                    annotations: Context.make(McpSchema.EnabledWhen, () => false),
                    handle: neverRead,
                  });
              }
              if (skillCatalogs.length > 0 && servesSkills(method)) {
                let skillServed = !replayBase || servingOwnSkill.has(server);
                const gatedSkill = (uri: string) =>
                  Effect.gen(function* () {
                    const gated = yield* Layer.build(lister.layer);
                    const context = yield* Effect.context<Base.McpServer>();
                    yield* Base.registerSkill(placeholderSkill(uri)).pipe(
                      Effect.provideContext(
                        Context.merge(context, gated as Context.Context<never>),
                      ),
                      Effect.orDie,
                    );
                    skillServed = true;
                  });
                if (listingFirst && listsSkills)
                  yield* gatedSkill("apps-catalog://listing/SKILL.md");
                const servedStatically = server.resources.some(
                  (entry) => entry.resource.uri === requestedUri,
                );
                if (listingFirst && readsSkill && !servedStatically) {
                  const own = skillUriOf(requestedUri);
                  if (own !== undefined) yield* gatedSkill(own);
                  else {
                    const gated = yield* Layer.build(lister.layer);
                    yield* server.addResource({
                      resource: new McpSchema.Resource({ uri: requestedUri, name: requestedUri }),
                      annotations: Context.empty(),
                      services: gated as Context.Context<never>,
                      handle: Effect.fail(new McpSchema.InternalError({ message: "Never served" })),
                    });
                    skillServed = true;
                  }
                }
                if (!listingFirst && found.skills !== undefined)
                  for (const skill of found.skills) {
                    const registered = yield* Effect.result(Base.registerSkill(skill));
                    if (registered._tag === "Failure") {
                      yield* Effect.logWarning(
                        `Left out a catalog skill: ${registered.failure.message}`,
                      );
                      continue;
                    }
                    skillServed = true;
                  }
                if (!skillServed)
                  yield* Base.registerSkill({
                    ...placeholderSkill("apps-catalog://presence/SKILL.md"),
                    annotations: Context.make(McpSchema.EnabledWhen, () => false),
                  }).pipe(Effect.orDie);
              }
              if (entries.length > 0 && !served)
                yield* server.addTool({
                  tool: hidden("apps.catalog-presence"),
                  annotations: Context.make(McpSchema.EnabledWhen, () => false),
                  handle: () => neverServed,
                });
            });
          const answer = (router: HttpRouter.HttpRouter) =>
            Effect.gen(function* () {
              const forwarded = HttpServerRequest.fromWeb(
                new Request(new URL(request.url, "http://app.internal"), {
                  method: request.method,
                  headers: request.headers as Record<string, string>,
                  signal: (request.source as globalThis.Request).signal,
                  ...(request.method === "POST" ? { body } : {}),
                }),
              );
              return yield* router
                .asHttpEffect()
                .pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, forwarded));
            });
          /** The transport built once for this app, which the caller's own catalogs do not change. */
          const answeredStatic = () =>
            Effect.flatMap(baseTransport(), (built) =>
              answer(Context.get(built, HttpRouter.HttpRouter)),
            );
          const answered = (served: Effect.Effect<void, unknown, Base.McpServer | Scope.Scope>) =>
            Effect.gen(function* () {
              const built = yield* transport(served, options, yield* Effect.scope);
              return yield* answer(Context.get(built, HttpRouter.HttpRouter));
            });
          /**
           * The gated placeholders the first answer listed by, replaced by disabled ones: a listing
           * answered from the same server again must not run the catalogs a second time.
           */
          const settleListing = (server: Service) =>
            Effect.gen(function* () {
              if (listsTools)
                yield* server.addTool({
                  tool: hidden("apps.catalog-listing"),
                  annotations: Context.make(McpSchema.EnabledWhen, () => false),
                  handle: () => neverServed,
                });
              if (listsPrompts)
                yield* server.addPrompt({
                  prompt: new McpSchema.Prompt({ name: "apps.catalog-listing" }),
                  annotations: Context.make(McpSchema.EnabledWhen, () => false),
                  completions: {},
                  handle: () => neverServed,
                });
              if (listsResources)
                yield* server.addResource({
                  resource: new McpSchema.Resource({
                    uri: "apps-catalog:listing",
                    name: "apps.catalog-listing",
                  }),
                  annotations: Context.make(McpSchema.EnabledWhen, () => false),
                  handle: neverRead,
                });
              if (listsTemplates)
                yield* server.addResourceTemplate({
                  template: new McpSchema.ResourceTemplate({
                    uriTemplate: "apps-catalog:listing/{never}",
                    name: "apps.catalog-listing",
                  }),
                  annotations: Context.make(McpSchema.EnabledWhen, () => false),
                  routerPath: "apps-catalog/listing",
                  completions: {},
                  handle: () => neverRead,
                });
            });
          if (method === DESCRIBE_METHOD) {
            const plain = yield* answeredStatic();
            if (!(yield* answeredUnknownMethod(plain))) return plain;
            const id = Option.isSome(message) ? message.value.id : null;
            let tool: McpSchema.Tool | undefined;
            for (const entry of entries) {
              if (entry.describe === undefined) continue;
              const described = yield* Effect.result(entry.describe(name));
              if (described._tag === "Failure")
                return yield* HttpServerResponse.json({
                  jsonrpc: "2.0",
                  id,
                  error: {
                    code: McpSchema.INTERNAL_ERROR_CODE,
                    message: described.failure.message,
                  },
                });
              tool = described.success;
              if (tool !== undefined) break;
            }
            return yield* HttpServerResponse.json({
              jsonrpc: "2.0",
              id,
              result: {
                tool:
                  tool === undefined
                    ? null
                    : yield* Schema.encodeUnknownEffect(McpSchema.Tool)(tool).pipe(Effect.orDie),
              },
            });
          }
          if (method === APPROVAL_METHOD) {
            const plain = yield* answeredStatic();
            if (!(yield* answeredUnknownMethod(plain))) return plain;
            const args = Predicate.isReadonlyObject(params.arguments)
              ? (params.arguments as Readonly<Record<string, unknown>>)
              : {};
            let answer: ApprovalAnswer | DecidedApproval | null = null;
            for (const entry of entries) {
              const given = yield* entry.approval(name, args);
              if (given !== undefined) {
                answer = given;
                break;
              }
            }
            const id = Option.isSome(message) ? message.value.id : null;
            return yield* HttpServerResponse.json({
              jsonrpc: "2.0",
              id,
              result:
                answer !== null && typeof answer === "object"
                  ? { approval: answer.approval, revision: answer.revision }
                  : { approval: answer },
            });
          }
          const servesEvents = registeredEvents.length > 0 || eventCatalogs.length > 0;
          const rpcId = Option.isSome(message) ? message.value.id : null;
          const rpcFailure = (error: McpSchema.McpErrorBase) =>
            HttpServerResponse.json({
              jsonrpc: "2.0",
              id: rpcId,
              error: {
                code: error.code,
                message: error.message,
                ...(error.data === undefined ? {} : { data: error.data }),
              },
            });
          if (method === "events/list" && servesEvents) {
            const plain = yield* answeredStatic();
            if (!(yield* answeredUnknownMethod(plain))) return plain;
            const listed = yield* Effect.result(
              listedApart(eventCatalogs, (entry) => entry.list, "event"),
            );
            if (listed._tag === "Failure") return yield* rpcFailure(listed.failure);
            const registeredNames = new Set(registeredEvents.map((event) => event.name));
            const fromCatalogs = listed.success.filter((event) => {
              if (!registeredNames.has(event.name)) return (registeredNames.add(event.name), true);
              return false;
            });
            return yield* HttpServerResponse.json({
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                events: [...registeredEvents.map(eventDefinition), ...fromCatalogs],
              },
            });
          }
          if (
            (method === "events/subscribe" || method === "events/unsubscribe") &&
            eventCatalogs.length > 0
          ) {
            const plain = yield* answeredStatic();
            if (!(yield* answeredUnknownMethod(plain))) return plain;
            const request = Schema.decodeUnknownOption(EventsRequest)(params);
            if (
              Option.isNone(request) ||
              (method === "events/subscribe" && request.value.delivery.secret === undefined)
            )
              return yield* rpcFailure(
                new McpSchema.McpErrorBase({
                  code: McpSchema.INVALID_PARAMS_ERROR_CODE,
                  message: `${method} takes a name, filter arguments and a webhook delivery`,
                }),
              );
            const asked = request.value;
            const registered = registeredEvents.some((event) => event.name === asked.name);
            for (const entry of registered ? [] : eventCatalogs) {
              const answer = yield* Effect.result<
                EventGrant | true | undefined,
                McpSchema.McpErrorBase,
                never
              >(
                method === "events/subscribe"
                  ? entry.subscribe({
                      name: asked.name,
                      arguments: asked.arguments,
                      delivery: {
                        mode: "webhook",
                        url: asked.delivery.url,
                        secret: asked.delivery.secret ?? "",
                      },
                      ...(asked.ttlMs === undefined ? {} : { ttlMs: asked.ttlMs }),
                    })
                  : entry.unsubscribe({
                      name: asked.name,
                      arguments: asked.arguments,
                      delivery: { mode: "webhook", url: asked.delivery.url },
                    }),
              );
              if (answer._tag === "Failure") return yield* rpcFailure(answer.failure);
              if (answer.success === undefined) continue;
              return yield* HttpServerResponse.json({
                jsonrpc: "2.0",
                id: rpcId,
                result: answer.success === true ? {} : answer.success,
              });
            }
            return yield* rpcFailure(
              new McpSchema.McpErrorBase({
                code: EVENT_NOT_FOUND_CODE,
                message: registered
                  ? `${asked.name} is delivered by Executor; subscribe to it there`
                  : "No event with this name",
                data: { kind: "event" },
              }),
            );
          }
          const discover = Effect.gen(function* () {
            const plain = yield* answeredStatic();
            if (!(yield* answeredWithResult(plain))) return plain;
            const reads = yield* Effect.forEach(instructions, (part) =>
              Effect.map(part.read, (read) => ({ part, read })),
            );
            const parts = reads.flatMap(({ part, read }) =>
              read === undefined || read.text.trim() === ""
                ? []
                : [partInstructions({ prefix: part.prefix, title: read.title, text: read.text })],
            );
            const icons =
              options.icons === undefined
                ? reads.find(({ read }) => read?.icons !== undefined && read.icons.length > 0)?.read
                    ?.icons
                : undefined;
            if (parts.length === 0 && icons === undefined) return plain;
            return yield* withDiscoverInstructions(plain, {
              instructions: [
                ...(options.instructions === undefined || options.instructions === ""
                  ? []
                  : [options.instructions]),
                ...parts,
              ].join("\n\n"),
              icons,
            });
          });
          if (method === "server/discover" && (servesEvents || instructions.length > 0)) {
            const discovered = yield* discover;
            return servesEvents ? yield* withEventsCapability(discovered) : discovered;
          }
          const usesCatalogs =
            (entries.length > 0 &&
              method === "tools/call" &&
              name !== "" &&
              !recordedTools.has(name)) ||
            (declaresUserAccounts && method === "tools/call" && name === CONNECT_TOOL) ||
            (prompts.length > 0 &&
              ((method === "prompts/get" && name !== "" && !recordedPrompts.has(name)) ||
                (method === "completion/complete" &&
                  referencedPrompt !== "" &&
                  !recordedPrompts.has(referencedPrompt)))) ||
            (resourceCatalogs.length > 0 &&
              method === "resources/read" &&
              requestedUri !== "" &&
              !readsSkill);
          if (
            !listsTools &&
            !listsPrompts &&
            !listsResources &&
            !listsTemplates &&
            !listsSkills &&
            !readsSkill
          )
            return yield* usesCatalogs
              ? answered(registrations(undefined, undefined, false))
              : answeredStatic();
          const admitted = yield* transport(
            registrations(undefined, undefined, true),
            options,
            yield* Effect.scope,
          );
          const admittedAnswer = yield* answer(Context.get(admitted, HttpRouter.HttpRouter));
          if (skillRefusal !== undefined)
            return yield* HttpServerResponse.json({
              jsonrpc: "2.0",
              id: Option.isSome(message) ? message.value.id : null,
              error: { code: McpSchema.INTERNAL_ERROR_CODE, message: skillRefusal.message },
            });
          if (
            found.tools === undefined &&
            found.prompts === undefined &&
            found.resources === undefined &&
            found.templates === undefined &&
            found.skills === undefined
          )
            return admittedAnswer;
          const listed = (replayBase: boolean) =>
            registrations(
              found.tools === undefined ? undefined : { tools: found.tools },
              found.prompts === undefined ? undefined : { prompts: found.prompts },
              false,
              replayBase,
            );
          if (found.skills !== undefined) return yield* answered(listed(true));
          const admittedServer = Context.get(admitted, Base.McpServer);
          yield* settleListing(admittedServer);
          yield* listed(false).pipe(Effect.provideService(Base.McpServer, admittedServer));
          return yield* answer(Context.get(admitted, HttpRouter.HttpRouter));
        }),
      );
    }),
  );
  return route.pipe(Layer.provideMerge(recorderLayer), Layer.provideMerge(catalogsLayer));
};

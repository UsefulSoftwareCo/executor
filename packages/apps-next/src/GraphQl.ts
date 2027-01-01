/**
 * A GraphQL endpoint as tools in the app's own MCP server, called as the
 * caller. Each root query field is a tool `<prefix>.query_<field>` and each
 * root mutation field a tool `<prefix>.mutation_<field>`; subscriptions are
 * not served.
 *
 * ```ts
 * import { GraphQl } from "apps/graphql"
 * import { Effect } from "effect"
 * import { accounts } from "./accounts.ts"
 *
 * export const Linear = GraphQl.tools({
 *   prefix: "linear",
 *   description: "Linear issues, projects and teams.",
 *   url: "https://api.linear.app/graphql",
 *   http: Effect.map(accounts.user.linear.mine, (account) => account.http),
 * })
 * ```
 */
import { Duration, Effect, Layer, Option, Predicate, Schema, Stream } from "effect";
import { McpSchema } from "effect/ai";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { getIntrospectionQuery } from "graphql";
import type * as Accounts from "./Accounts.ts";
import {
  definitions as definitionsOf,
  InvalidSchema,
  InvalidSelection,
  Introspection,
  operation,
  type Definition,
} from "./internal/graphql-schema.ts";
import { nestsWithin } from "./internal/nesting.ts";
import * as CatalogStore from "./internal/catalog-store.ts";
import * as AccountIdentity from "./internal/account-identity.ts";
import { accountOf, catalogStore, type Summary } from "./internal/graphql-store.ts";
import * as SharedWork from "./internal/shared-work.ts";
import {
  failureKind,
  isAccountError,
  sameOrigin,
  type FailureKind,
  type PartHttp,
} from "./internal/same-origin-http.ts";
import * as McpServer from "./McpServer.ts";
import * as Parts from "./Parts.ts";
import * as Provider from "./Provider.ts";
import * as Session from "./Session.ts";

export interface Options<R = never> extends Parts.PartOptions<R> {
  /** The first segment of every tool's name: `linear` lists `linear.query_issues`. */
  readonly prefix: string;
  /** What the endpoint is for, in a line: it heads the part's instructions. */
  readonly description: string;
  /** The GraphQL endpoint, which takes a POST of `{ query, variables }`. */
  readonly url: string;
  /**
   * How to reach the endpoint, run on each request so it is the caller's:
   * `Effect.map(accounts.user.x.mine, (account) => account.http)` for each
   * member's own account. Default: the app's own `HttpClient`, for an open
   * endpoint.
   */
  readonly http?: Effect.Effect<PartHttp, Session.NoSession | Accounts.AccountError, R> | undefined;
}

/** The JSON-RPC error code a listing fails with when it needs a caller or an account. */
export const CALLER_REQUIRED_CODE = -32001 as const;

/** How long an introspected catalog is listed without introspecting again. */
export const FRESH_FOR_MS = 5 * 60 * 1000;

/** How long one request to the endpoint may take, as in today's format. */
export const TIMEOUT_MS = 30_000;
const maxAnswerBytes = 32 * 1024 * 1024;
const maxAnswerNesting = 64;

/** How long past that a kept catalog is still listed when introspecting again fails. */
export const STALE_FOR_MS = 24 * 60 * 60 * 1000;

const prefixPattern = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;

const maxStatedErrors = 5;

const maxStatedLength = 500;

const maxRefusedBodyBytes = 64 * 1024;

class EndpointFailed extends Schema.TaggedError<EndpointFailed>()("EndpointFailed", {
  kind: Schema.Literals([
    "unauthorized",
    "forbidden",
    "rate_limited",
    "unavailable",
    "rejected",
    "failed",
  ]),
}) {}

class EndpointAnswered extends Schema.TaggedError<EndpointAnswered>()("EndpointAnswered", {
  errors: Schema.Array(Schema.Unknown),
  data: Schema.optional(Schema.Unknown),
}) {}

const Answer = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  errors: Schema.optional(Schema.Array(Schema.Unknown)),
});
const decodeAnswer = Schema.decodeUnknownOption(Answer);

const StatedError = Schema.Struct({
  message: Schema.String,
  path: Schema.optional(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
  extensions: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeStated = Schema.decodeUnknownOption(StatedError);

const bounded = (text: string) =>
  text.length <= maxStatedLength ? text : `${text.slice(0, maxStatedLength)}…`;

const stated = (errors: ReadonlyArray<unknown>) =>
  errors.slice(0, maxStatedErrors).flatMap((error) =>
    Option.toArray(decodeStated(error)).map(({ message, path, extensions }) => ({
      message: bounded(message),
      ...(path === undefined || path.length === 0 ? {} : { path: path.slice(0, 16) }),
      ...(typeof extensions?.["code"] === "string" ? { code: bounded(extensions["code"]) } : {}),
    })),
  );

const Coded = Schema.Struct({
  type: Schema.optional(Schema.String),
  extensions: Schema.optional(Schema.Struct({ code: Schema.optional(Schema.Unknown) })),
});
const decodeCoded = Schema.decodeUnknownOption(Coded);

const codedKind = (errors: ReadonlyArray<unknown>): FailureKind | undefined => {
  const codes = errors.flatMap((error) =>
    Option.match(decodeCoded(error), {
      onNone: () => [],
      onSome: (coded) => [coded.type, coded.extensions?.code],
    }),
  );
  if (codes.includes("RATE_LIMITED") || codes.includes("TOO_MANY_REQUESTS")) return "rate_limited";
  if (codes.includes("UNAUTHENTICATED")) return "unauthorized";
  if (codes.includes("FORBIDDEN")) return "forbidden";
  return undefined;
};

const kindOf = (error: unknown): FailureKind =>
  Predicate.isTagged(error, "EndpointFailed") && Predicate.hasProperty(error, "kind")
    ? (error.kind as FailureKind)
    : failureKind(error);

const linkFailure = (error: Accounts.NotLinked | Accounts.NeedsReconnection) =>
  McpSchema.CallToolResult.make({
    isError: true,
    content: [McpSchema.TextContent.make({ type: "text", text: error.message })],
    structuredContent: {
      _tag: error._tag,
      account: error.account,
      owner: error.owner,
      ...(error.url === undefined ? {} : { url: error.url }),
    },
  });

const refusedErrors = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    const type = response.headers["content-type"]?.split(";")[0]?.trim() ?? "";
    const length = Number(response.headers["content-length"] ?? "0");
    if (!/^application\/(?:[\w.-]+\+)?json$/iu.test(type) || length > maxRefusedBodyBytes)
      return [];
    const text = yield* response.stream.pipe(
      Stream.mapError(() => "unread" as const),
      Stream.limitBytes(maxRefusedBodyBytes, () => Stream.fail("unread" as const)),
      Stream.decodeText(),
      Stream.mkString,
      Effect.orElseSucceed(() => ""),
    );
    const parsed = yield* Effect.orElseSucceed(
      Effect.try(() => JSON.parse(text) as unknown),
      () => undefined,
    );
    const answer = decodeAnswer(parsed);
    return Option.isSome(answer) ? stated(answer.value.errors ?? []) : [];
  });

const listedTool = (
  prefix: string,
  tool: Summary & { readonly inputSchema?: Readonly<Record<string, unknown>> | undefined },
) =>
  new McpSchema.Tool({
    name: `${prefix}.${tool.name}`,
    description: tool.description,
    inputSchema: (tool.inputSchema ?? { type: "object" }) as McpSchema.Tool["inputSchema"],
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly },
  });

/** The introspections running now, per app, shared by concurrent listings of one catalog. */
const introspections = SharedWork.perOwner();

const maxNamedAbridged = 10;

const argumentsSchema = (tool: McpSchema.Tool) => {
  const schema = tool.inputSchema as Readonly<Record<string, unknown>>;
  const properties = Predicate.isReadonlyObject(schema.properties)
    ? (schema.properties as Readonly<Record<string, unknown>>)
    : {};
  const inner = properties["arguments"];
  return Predicate.isReadonlyObject(inner) ? (inner as Readonly<Record<string, unknown>>) : {};
};

const argumentsTool = (tool: McpSchema.Tool) =>
  new McpSchema.Tool({
    name: tool.name,
    inputSchema: argumentsSchema(tool) as McpSchema.Tool["inputSchema"],
  });

const withoutProvidedArguments = <R>(
  provided: Parts.Provided<R> | undefined,
  tool: McpSchema.Tool,
): McpSchema.Tool => {
  if (provided === undefined || Object.keys(provided).length === 0) return tool;
  const trimmed = Parts.withoutProvided(provided, argumentsTool(tool)).inputSchema as Readonly<
    Record<string, unknown>
  >;
  const schema = tool.inputSchema as Readonly<Record<string, unknown>>;
  const stillRequired = Array.isArray(trimmed.required) && trimmed.required.length > 0;
  return new McpSchema.Tool({
    ...tool,
    inputSchema: {
      ...schema,
      type: "object",
      properties: {
        ...(schema.properties as Readonly<Record<string, unknown>>),
        arguments: trimmed,
      },
      required: stillRequired ? ["arguments"] : [],
    } as McpSchema.Tool["inputSchema"],
  });
};

const CallInput = Schema.Struct({
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  select: Schema.optional(Schema.String),
});
const decodeCallInput = Schema.decodeUnknownOption(CallInput);

/**
 * A part of the app's MCP server serving a GraphQL endpoint's root fields as
 * tools, read as the caller. Merge it beside the app's toolkits under
 * `McpServer.layerHttpRequestScoped`.
 *
 * **Details**
 *
 * - A tool's input is `{ arguments, select? }`: `arguments` are the field's
 *   arguments, and `select` the fields to return for an object result (by
 *   default its scalar fields). A query is read-only and a mutation is not.
 * - The endpoint is introspected at a listing, as the caller, and its catalog
 *   kept in the app's `KeyValueStore`: per member when `http` gives the
 *   caller's client, once for the app otherwise. A listing within
 *   {@link FRESH_FOR_MS} of the last introspection reads the kept catalog;
 *   after that it introspects again, and when that fails a catalog under
 *   {@link STALE_FOR_MS} older still lists. Listings for the same member (or
 *   the app) that arrive while an introspection runs share it, and one that
 *   stops waiting does not fail the others. Members whose endpoint answers the
 *   same schema keep one copy of it.
 * - Executor's own listing gets summaries, and asks `executor/describe` for a
 *   tool's input schema; other clients list whole tools.
 * - A tool's input schema holds the input types its arguments reach, under
 *   `$defs`. One past 512 KiB, and then the largest until all fit in 8 MiB,
 *   name their input object arguments by GraphQL type instead, and a warning
 *   names those tools: every field stays listed and callable.
 * - A call never introspects: it reads its field from the kept catalog, so a
 *   caller whose catalog has not been listed is told so.
 * - With no caller (a member's account and nobody signed in), a listing fails
 *   with code {@link CALLER_REQUIRED_CODE}. A caller who has not linked the
 *   account sees none of this part's tools, and a call answers `NotLinked`, with the page where the account is linked.
 * - Redirects: a 301, 302, 307 or 308 on `url`'s origin is followed, keeping
 *   method and body, up to three times. One to another origin is not
 *   followed, so a member's credential never leaves `url`'s origin; the app's
 *   log names the origin it pointed to.
 * - Failures: an HTTP failure reaches the caller as a fixed text naming the
 *   part and a kind read from the status (`unauthorized`, `forbidden`,
 *   `rate_limited`, `unavailable`, `rejected`, or `failed` with no status). The `errors` the endpoint
 *   answered are its answer to the caller, and reach them bounded: an error
 *   result whose `structuredContent` holds `errors` and any partial `data`.
 */
export const tools = <R = never>(
  options: Options<R>,
): Layer.Layer<
  never,
  never,
  McpServer.ToolCatalogs | HttpClient.HttpClient | KeyValueStore.KeyValueStore | R
> => {
  if (!prefixPattern.test(options.prefix))
    throw new Error(
      `GraphQl.tools: "${options.prefix}" must start with a letter or _ and hold no dot`,
    );
  if (options.description.trim().length === 0)
    throw new Error(`GraphQl.tools: "${options.prefix}" needs a description`);
  const { prefix, url } = options;
  const parsedUrl = new URL(url);
  if (parsedUrl.username !== "" || parsedUrl.password !== "" || parsedUrl.hash !== "")
    throw new Error(
      `GraphQl.tools: the url of "${options.prefix}" may not carry a user, a password or a fragment; send credentials with http`,
    );
  const origin = parsedUrl.origin;
  const label = `"${prefix}"`;
  const part = "GraphQl.tools";
  const scope =
    options.http === undefined
      ? Effect.succeed("app")
      : Session.current.pipe(
          Effect.map((session) => `user:${session.user.id}`),
          Effect.catchTag("NoSession", () => Effect.succeed("app")),
        );
  const authorClient = Effect.gen(function* () {
    const author: PartHttp =
      options.http === undefined ? yield* HttpClient.HttpClient : yield* options.http;
    return author;
  });
  const clientOf = (author: PartHttp) => sameOrigin(author, origin, label, part);
  const client = Effect.flatMap(authorClient, clientOf);
  type Connected = Effect.Success<typeof client>;
  const post = ({ http, surfaced }: Connected, body: object) =>
    Effect.gen(function* () {
      return yield* surfaced(
        Effect.gen(function* () {
          const response = yield* http.execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeader(
                "accept",
                "application/graphql-response+json, application/json",
              ),
              HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
            ),
          );
          if (response.status < 200 || response.status >= 300) {
            const errors = yield* refusedErrors(response);
            if (
              errors.length > 0 &&
              response.status < 500 &&
              response.status !== 401 &&
              response.status !== 403 &&
              response.status !== 429
            )
              return yield* new EndpointAnswered({ errors });
            return yield* new EndpointFailed({
              kind: Provider.statusKind(response) ?? "failed",
            });
          }
          const text = yield* response.stream.pipe(
            Stream.mapError(() => new EndpointFailed({ kind: "unavailable" })),
            Stream.limitBytes(maxAnswerBytes, () =>
              Stream.fail(new EndpointFailed({ kind: "failed" })),
            ),
            Stream.decodeText(),
            Stream.mkString,
          );
          const parsed = yield* Effect.try({
            try: () => JSON.parse(text) as unknown,
            catch: () => new EndpointFailed({ kind: "failed" }),
          });
          if (!nestsWithin(parsed, maxAnswerNesting))
            return yield* new EndpointFailed({ kind: "failed" });
          const answer = decodeAnswer(parsed);
          if (Option.isNone(answer)) return yield* new EndpointFailed({ kind: "failed" });
          const coded = codedKind(answer.value.errors ?? []);
          if (coded !== undefined) return yield* new EndpointFailed({ kind: coded });
          return answer.value;
        }).pipe(
          Effect.timeoutOrElse({
            duration: TIMEOUT_MS,
            orElse: () => Effect.fail(new EndpointFailed({ kind: "unavailable" })),
          }),
        ),
      );
    });
  const introspect = (author: PartHttp) =>
    Effect.gen(function* () {
      const answer = yield* post(yield* clientOf(author), { query: getIntrospectionQuery() });
      if (answer.errors !== undefined && answer.errors.length > 0)
        return yield* new EndpointAnswered({ errors: stated(answer.errors) });
      const introspection = yield* Schema.decodeUnknownEffect(Introspection)(answer.data).pipe(
        Effect.mapError(
          () => new InvalidSchema({ message: "the introspection answer is not a schema" }),
        ),
      );
      const compiled = yield* Effect.try({
        try: () => definitionsOf(introspection),
        catch: (error) =>
          error instanceof InvalidSchema
            ? error
            : new InvalidSchema({ message: "the schema could not be read" }),
      });
      if (compiled.abridged.length > 0)
        yield* Effect.logWarning(
          `${part}: the endpoint under ${label} has input types too large to describe whole; ${compiled.abridged.length} of its ${compiled.definitions.length} tools name their input object arguments by GraphQL type instead (${compiled.abridged.slice(0, maxNamedAbridged).join(", ")}${compiled.abridged.length > maxNamedAbridged ? ", …" : ""})`,
        );
      return compiled.definitions;
    });
  const unmatched = (definitions: ReadonlyArray<Definition>) =>
    Effect.gen(function* () {
      const names = new Set(definitions.map((definition) => definition.name));
      const operations = options.operations;
      const named = operations === undefined ? [] : (operations.allow ?? operations.block ?? []);
      const unknown = named.filter((name) => !names.has(name));
      if (unknown.length > 0)
        yield* Effect.logWarning(
          `${part}: the operations of the part under ${label} name ${unknown.join(", ")}, which the endpoint does not have`,
        );
      const unused = Parts.unusedProvided(
        options.provided,
        definitions.map((definition) =>
          argumentsTool(
            new McpSchema.Tool({
              name: definition.name,
              inputSchema: definition.inputSchema as McpSchema.Tool["inputSchema"],
            }),
          ),
        ),
      );
      if (unused.length > 0)
        yield* Effect.logWarning(
          `${part}: the part under ${label} provides ${unused.join(", ")}, which no field of the endpoint takes`,
        );
    });
  const listingFailure = (error: unknown) =>
    new McpSchema.McpErrorBase({
      code: McpSchema.INTERNAL_ERROR_CODE,
      message: Predicate.isTagged(error, "InvalidSchema")
        ? `The GraphQL endpoint under ${label} answered a schema its tools cannot be made from`
        : Predicate.isTagged(error, "EndpointAnswered") && Predicate.hasProperty(error, "errors")
          ? `The GraphQL endpoint under ${label} refused introspection with ${Array.isArray(error.errors) ? error.errors.length : 0} errors`
          : `The GraphQL endpoint under ${label} did not list its tools (${kindOf(error)})`,
      data: { reason: "remote-failed", kind: kindOf(error), prefix },
    });
  const listing = <A>(
    read: (
      store: Effect.Success<ReturnType<typeof catalogStore>>,
      pointer: CatalogStore.Pointer,
      account: string | undefined,
    ) => Effect.Effect<Option.Option<ReadonlyArray<A>>, KeyValueStore.KeyValueStoreError>,
  ) =>
    Effect.gen(function* () {
      const kv = yield* KeyValueStore.KeyValueStore;
      const scoped = yield* scope;
      const store = yield* catalogStore(`${prefix} ${url}`, scoped);
      const author = yield* authorClient;
      const account =
        options.http === undefined ? undefined : yield* AccountIdentity.identityOf(author);
      if (options.http !== undefined) yield* AccountIdentity.checkOf(author);
      const kept = yield* store.pointer;
      const stored = kept !== undefined && accountOf(kept) === account ? kept : undefined;
      const pointer = yield* CatalogStore.kept(stored, {
        freshFor: Duration.millis(FRESH_FOR_MS),
        staleFor: Duration.millis(STALE_FOR_MS),
        waits: true,
        refresh: () =>
          introspections(kv).run(
            JSON.stringify([prefix, url, scoped, account ?? null]),
            Effect.gen(function* () {
              const definitions = yield* introspect(author);
              yield* unmatched(definitions);
              return yield* store.replace(definitions, account);
            }),
          ),
        final: (error) =>
          Predicate.isTagged(error, "NoSession") ||
          Predicate.isTagged(error, "NotLinked") ||
          Predicate.isTagged(error, "NeedsReconnection"),
        failed: (error) =>
          `${part}: introspecting the endpoint under ${label} failed (${kindOf(error)}); listing the catalog kept from ${new Date(stored?.storedAt ?? 0).toISOString()}`,
      });
      const listed = yield* read(store, pointer, account);
      if (Option.isNone(listed))
        return yield* new InvalidSchema({ message: "the kept catalog could not be read" });
      return listed.value;
    });
  const listed = <A extends Summary>(
    read: Parameters<typeof listing<A>>[0],
    toTool: (tool: A) => McpSchema.Tool,
  ) =>
    listing(read).pipe(
      Effect.map((tools) =>
        tools.filter((tool) => Parts.serves(options.operations, tool.name)).map(toTool),
      ),
      Effect.catch((error) =>
        Predicate.isTagged(error, "NoSession")
          ? Effect.fail(
              new McpSchema.McpErrorBase({
                code: CALLER_REQUIRED_CODE,
                message: (error as Session.NoSession).message,
                data: { reason: "caller-required", prefix },
              }),
            )
          : Predicate.isTagged(error, "NotLinked")
            ? Effect.succeed([])
            : Predicate.isTagged(error, "NeedsReconnection")
              ? Effect.fail(
                  new McpSchema.McpErrorBase({
                    code: McpSchema.INTERNAL_ERROR_CODE,
                    message: `The account behind ${label} needs reconnecting`,
                    data: { reason: "remote-failed", kind: "needs-reconnection", prefix },
                  }),
                )
              : Effect.fail(listingFailure(error)),
      ),
    );
  const list = listed(
    (store, pointer, account) => store.listing(pointer, account),
    (tool) => withoutProvidedArguments(options.provided, listedTool(prefix, tool)),
  );
  const summaries = listed(
    (store, pointer, account) => store.summaries(pointer, account),
    (tool) => listedTool(prefix, tool),
  );
  const run = (
    connected: Connected,
    definition: Definition,
    args: Readonly<Record<string, unknown>>,
  ) =>
    Effect.gen(function* () {
      const input = decodeCallInput(args);
      if (
        Option.isNone(input) ||
        Object.keys(args).some((key) => key !== "arguments" && key !== "select")
      )
        return yield* new McpSchema.InvalidParams({
          message: `${prefix}.${definition.name} takes { arguments, select? }`,
        });
      const taken =
        options.provided === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(options.provided).filter(([key]) =>
                definition.arguments.some((arg) => arg.name === key),
              ),
            );
      const variables = yield* Parts.withProvided(taken, input.value.arguments ?? {});
      const unknown = Object.keys(variables).filter(
        (name) => !definition.arguments.some((arg) => arg.name === name),
      );
      if (unknown.length > 0)
        return yield* new McpSchema.InvalidParams({
          message: `${prefix}.${definition.name} has no argument ${unknown.join(", ")}`,
        });
      const query = yield* Effect.try({
        try: () => operation(definition, variables, input.value.select),
        catch: (error) =>
          new McpSchema.InvalidParams({
            message:
              error instanceof InvalidSelection
                ? error.message
                : `select for ${prefix}.${definition.name} is not a GraphQL selection`,
          }),
      });
      const answer = yield* post(connected, { query, variables });
      if (answer.errors !== undefined && answer.errors.length > 0)
        return yield* new EndpointAnswered({
          errors: stated(answer.errors),
          ...(answer.data === undefined || answer.data === null ? {} : { data: answer.data }),
        });
      if (
        answer.data === undefined ||
        answer.data === null ||
        !Object.hasOwn(answer.data, definition.field)
      )
        return yield* new EndpointFailed({ kind: "failed" });
      return McpSchema.CallToolResult.make({
        content: [McpSchema.TextContent.make({ type: "text", text: JSON.stringify(answer.data) })],
        structuredContent: answer.data,
      });
    });
  const call = (name: string, args: Readonly<Record<string, unknown>>) =>
    !name.startsWith(`${prefix}.`) ||
    !Parts.serves(options.operations, name.slice(prefix.length + 1))
      ? Effect.succeed(undefined)
      : Effect.gen(function* () {
          const connected = yield* client;
          const store = yield* catalogStore(`${prefix} ${url}`, yield* scope);
          const found = yield* store.definition(name.slice(prefix.length + 1));
          if (!found.listed) {
            yield* post(connected, { query: "{ __typename }" }).pipe(
              Effect.catchIf(
                (error) => !isAccountError(error),
                () => Effect.void,
              ),
            );
            return yield* new McpSchema.InternalError({
              message: `The GraphQL tools under ${label} have not been listed for this caller yet, so ${name} is not known`,
            });
          }
          if (found.definition === undefined) return undefined;
          return yield* run(connected, found.definition, args);
        }).pipe(
          Effect.catch((error) =>
            Predicate.isTagged(error, "NotLinked") || Predicate.isTagged(error, "NeedsReconnection")
              ? Effect.succeed(
                  linkFailure(error as Accounts.NotLinked | Accounts.NeedsReconnection),
                )
              : Predicate.isTagged(error, "EndpointAnswered")
                ? Effect.succeed(
                    McpSchema.CallToolResult.make({
                      isError: true,
                      content: [
                        McpSchema.TextContent.make({
                          type: "text",
                          text: `The GraphQL endpoint under ${label} answered ${name} with errors: ${JSON.stringify((error as EndpointAnswered).errors)}`,
                        }),
                      ],
                      structuredContent: {
                        errors: (error as EndpointAnswered).errors,
                        ...((error as EndpointAnswered).data === undefined
                          ? {}
                          : { data: (error as EndpointAnswered).data }),
                      },
                    }),
                  )
                : Predicate.isTagged(error, "InvalidParams") ||
                    Predicate.isTagged(error, "InternalError")
                  ? Effect.fail(error as McpSchema.InvalidParams | McpSchema.InternalError)
                  : Effect.fail(
                      new McpSchema.InternalError({
                        message: Predicate.isTagged(error, "NoSession")
                          ? (error as Session.NoSession).message
                          : `Calling ${name} on the GraphQL endpoint under ${label} failed (${kindOf(error)})`,
                      }),
                    ),
          ),
        );
  const describe = (name: string) =>
    !name.startsWith(`${prefix}.`) ||
    !Parts.serves(options.operations, name.slice(prefix.length + 1))
      ? Effect.succeed(undefined)
      : Effect.gen(function* () {
          const store = yield* catalogStore(`${prefix} ${url}`, yield* scope);
          const found = yield* store.definition(name.slice(prefix.length + 1));
          if (!found.listed)
            return yield* new McpSchema.InternalError({
              message: `The GraphQL tools under ${label} have not been listed for this caller yet, so ${name} is not known`,
            });
          const definition = found.definition;
          if (definition === undefined) return undefined;
          return Parts.markedForApproval(
            options.approval,
            withoutProvidedArguments(
              options.provided,
              listedTool(prefix, {
                name: definition.name,
                description: definition.description,
                readOnly: definition.kind === "query",
                inputSchema: definition.inputSchema,
              }),
            ),
          );
        }).pipe(
          Effect.catchTag("KeyValueStoreError", () =>
            Effect.fail(
              new McpSchema.InternalError({
                message: `The GraphQL tools under ${label} could not be read to describe ${name}`,
              }),
            ),
          ),
        );
  const claimed = Effect.gen(function* () {
    const catalogs = yield* McpServer.ToolCatalogs;
    if (catalogs.prefixes.includes(prefix))
      return yield* Effect.die(
        new Error(
          `GraphQl.tools: two parts with the prefix "${prefix}" in one MCP server cannot be told apart at call time; give each its own`,
        ),
      );
    catalogs.prefixes.push(prefix);
    catalogs.instructions.push({
      prefix,
      read: Effect.succeed({ title: undefined, text: options.description }),
    });
  });
  return Layer.unwrap(
    Effect.as(
      claimed,
      McpServer.toolCatalog<R | KeyValueStore.KeyValueStore | HttpClient.HttpClient>({
        name: prefix,
        list: Effect.map(Parts.listedWhenLinked(options.http, list, true), (tools) =>
          tools.map((tool) => Parts.markedForApproval(options.approval, tool)),
        ),
        summaries: Effect.map(Parts.listedWhenLinked(options.http, summaries, true), (tools) =>
          tools.map((tool) => Parts.markedForApproval(options.approval, tool)),
        ),
        describe,
        call,
        approval: (name, args) =>
          !name.startsWith(`${prefix}.`) ||
          !Parts.serves(options.operations, name.slice(prefix.length + 1))
            ? Effect.succeed(undefined)
            : Parts.approvalOf(
                options.approval,
                name.slice(prefix.length + 1),
                Predicate.isReadonlyObject(args.arguments)
                  ? {
                      ...args,
                      arguments: Parts.withoutProvidedValues(
                        options.provided,
                        args.arguments as Readonly<Record<string, unknown>>,
                      ),
                    }
                  : args,
              ),
      }),
    ),
  );
};

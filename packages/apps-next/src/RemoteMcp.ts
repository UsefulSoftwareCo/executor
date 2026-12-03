/**
 * Proxy another MCP server as part of the app's own MCP server, as the caller.
 * It forwards the remote server's tools and prompts today, and gains its other
 * kinds (resources, skills) as they are built. Each request asks the remote
 * server with the HTTP client the author gives for the caller, so every member
 * sees their own tools, and a tool that appeared upstream a moment ago can be
 * called at once: a call never lists first.
 *
 * ```ts
 * import { RemoteMcp } from "apps"
 * import { Effect } from "effect"
 * import { accounts } from "./accounts.ts"
 *
 * export const Linear = RemoteMcp.proxy({
 *   prefix: "linear",
 *   url: "https://mcp.linear.app/mcp",
 *   http: Effect.map(accounts.user.linear.mine, (account) => account.http),
 * })
 * ```
 *
 * The remote server's tools are listed as `<prefix>.<name>`, or under their own
 * names for a part without a prefix.
 */
import {
  ByteSize,
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
  type SchemaIssue,
  Scope,
  Stream,
} from "effect";
import { McpClient, McpProtocol, McpSchema } from "effect/ai";
import { KeyValueStore } from "effect/persistence";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  HttpServerRequest,
} from "effect/http";
import * as Accounts from "./Accounts.ts";
import * as Parts from "./Parts.ts";
import * as Provider from "./Provider.ts";
import * as McpServer from "./McpServer.ts";
import * as CatalogStore from "./internal/catalog-store.ts";
import { maxNesting, nestsWithin } from "./internal/nesting.ts";
import { residentContext } from "./internal/resident.ts";
import * as SameOriginHttp from "./internal/same-origin-http.ts";
import { sealedStates } from "./internal/sealed-state.ts";
import { CALL_HEADER } from "./contract.ts";
import * as Session from "./Session.ts";

/** The HTTP client a part sends its requests with: the caller's account's, or one the author composes. */
export type RemoteHttp =
  | HttpClient.HttpClient
  | HttpClient.HttpClient.With<HttpClientError.HttpClientError | Accounts.AccountError>;

export interface Options<R = never> extends Parts.PartOptions<R> {
  /**
   * The first segment of every tool's name: `linear` lists `linear.create_issue`. Leave it
   * out to pass the remote server's names through unchanged in this app's own MCP server, so
   * an MCP App's page talking to that server calls back by its own names. One server may have
   * one part without a prefix.
   *
   * Executor's `/mcp` serves every app on one connection and names each tool
   * `<app slug>.<name>` (`<app slug>.<prefix>.<name>` with a prefix). It does not resolve a
   * bare name a page calls back by: a page's `tools/call` does not say which app's page sent
   * it, so a bare name would reach whichever app has a tool of that name, another app's when
   * the page's own app has none, and a different one after an install. Through `/mcp` a page
   * calls back by the full name; a remote page written for its own server's names shows its
   * results there, and its calls back by a bare name fail as an unknown tool.
   */
  readonly prefix?: string | undefined;
  /** The remote server's MCP endpoint, which speaks the 2025-11-25 revision. */
  readonly url: string;
  /**
   * How to reach the remote server, run on each request so it is the caller's:
   * `Effect.map(accounts.user.x.mine, (account) => account.http)` for each member's own
   * account. `NoSession` (nobody signed in), `NotLinked` and `NeedsReconnection`, from this
   * effect or from the client's requests, are answered as the details below say. Default:
   * the app's own `HttpClient`, for an open server.
   */
  readonly http?:
    | Effect.Effect<RemoteHttp, Session.NoSession | Accounts.AccountError, R>
    | undefined;
}

/** The JSON-RPC error code a listing fails with when it needs a caller or an account. */
export const CALLER_REQUIRED_CODE = -32001 as const;

const prefixPattern = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;

/** The MCP revisions a part speaks to a remote server, newest first. */
export const remoteRevisions = ["2026-07-28", "2025-11-25"] as const;

export type RemoteRevision = (typeof remoteRevisions)[number];

/**
 * Effect's client stops listing at 10,000 items and 16 MiB a message by default. A part lifts
 * both past the host's own caps, so the host decides what of a long list is stored and says how
 * much is left out.
 */
const remoteDiscoveryLimits = { maxItems: 50_000, maxPages: 1_000 } as const;

const remoteMaxMessageBytes = ByteSize.mebibytes(32);

/**
 * How long one exchange with the remote server may take, its body included: a listing or a
 * discovery as long as GraphQL's request, anything else (a tool call) as long as Executor lets
 * a call run.
 */
const exchangeDeadline = (method: string): Duration.Input =>
  method === "server/discover" || method === "initialize" || method.endsWith("/list")
    ? "30 seconds"
    : "5 minutes";

/** Fail an exchange with the remote server that outlasts its {@link exchangeDeadline}. */
const withinDeadline =
  (method: string) =>
  <A, E, R>(exchange: Effect.Effect<A, E, R>) =>
    exchange.pipe(
      Effect.timeoutOrElse({
        duration: exchangeDeadline(method),
        orElse: () =>
          Effect.fail(
            new RemoteRefused({
              message: `The remote server did not answer ${method} within ${Duration.format(Duration.fromInputUnsafe(exchangeDeadline(method)))}`,
            }),
          ),
      }),
    );

const remoteAnswerBytes = Number(remoteMaxMessageBytes);

/** How long a remote server's revision is remembered before it is asked again. */
export const REVISION_LIFETIME_MS = 24 * 60 * 60 * 1000;

const adapterOf = (revision: RemoteRevision) =>
  revision === "2026-07-28" ? McpProtocol.v2026_07_28 : McpProtocol.v2025_11_25;

/**
 * Where the revision a remote server speaks is remembered, by its address: the app's
 * `KeyValueStore` for a part, nothing for an account check.
 */
interface RevisionMemory {
  readonly recall: Effect.Effect<RemoteRevision | undefined>;
  readonly keep: (revision: RemoteRevision) => Effect.Effect<void>;
  readonly forget: Effect.Effect<void>;
}

const Remembered = Schema.fromJsonString(
  Schema.Struct({ revision: Schema.Literals(remoteRevisions), at: Schema.Number }),
);

const revisionMemory = (url: string) =>
  Effect.map(KeyValueStore.KeyValueStore, (store): RevisionMemory => {
    const key = `apps/remote-mcp/revision/${url}`;
    return {
      recall: Effect.gen(function* () {
        const raw = yield* store.get(key);
        if (raw === undefined) return undefined;
        const kept = yield* Schema.decodeUnknownEffect(Remembered)(raw);
        const now = yield* Clock.currentTimeMillis;
        return now - kept.at > REVISION_LIFETIME_MS ? undefined : kept.revision;
      }).pipe(Effect.orElseSucceed(() => undefined)),
      keep: (revision) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          store.set(key, JSON.stringify({ revision, at })),
        ).pipe(Effect.ignore),
      forget: store.remove(key).pipe(Effect.ignore),
    };
  });

/**
 * Whether a failed handshake says the remote server speaks another revision: Effect's
 * client refusing the version the server answered, a JSON-RPC "unsupported protocol
 * version" (-32022) or "method not found" (-32601) for the handshake's own method, or an
 * HTTP 400, 404, 405, 406 or 415 to it. A refused credential (401, 403) or an unreachable
 * server is not.
 */
const mismatched = (error: unknown) => {
  if (!Predicate.isTagged(error, "McpClientError") || !Predicate.hasProperty(error, "reason"))
    return false;
  const reason = error.reason;
  if (Predicate.isTagged(reason, "UnsupportedError")) return true;
  const code = Predicate.hasProperty(reason, "code") ? reason.code : undefined;
  if (code === -32022 || code === -32601) return true;
  return (
    Predicate.isTagged(reason, "HttpError") &&
    Predicate.hasProperty(reason, "status") &&
    [400, 404, 405, 406, 415].includes(Number(reason.status))
  );
};

const Exchanged = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
});

/** A notification the remote server sent while answering, handed on as it arrives. */
type Notice = (message: {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}) => Effect.Effect<void>;

const ignoreNotices: Notice = () => Effect.void;

const tooDeep = (method: string) =>
  `The remote server's answer to ${method} nests deeper than ${maxNesting} levels`;

/**
 * `http` with every JSON message of an answer, whole or in an event stream, refused before it is
 * read when it nests deeper than `maxNesting` (any other answer, such as a session's empty 204,
 * passes unchanged): Effect's client walks a listed tool's input schema
 * and writes a result back recursively, so a deeper answer would overflow the stack. The refusal
 * fails the answer's stream and is kept in `refused`, for the exchange to report as its own.
 */
/**
 * `effect` in a scope of its own whose closing, such as ending a 2025-11-25 session, may take at
 * most `sessionCloseDeadline`: an answer already in is not held back by a remote that never
 * finishes the goodbye.
 */
const scopedWithCloseDeadline = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Scope.make(), (scope) =>
    effect.pipe(
      Scope.provide(scope),
      Effect.onExit((exit) =>
        Scope.close(scope, exit).pipe(Effect.timeout(sessionCloseDeadline), Effect.ignore),
      ),
    ),
  );

/**
 * Every page of a remote list, as Effect's client scans one: the whole scan within its method's
 * deadline, and refused, not cut short, when it repeats a cursor, passes `maxPages` or
 * `maxItems`, or its items together pass one answer's size. A short list is never a success.
 */
const scanned = <A, E, R>(
  method: string,
  page: (
    cursor: string | undefined,
  ) => Effect.Effect<
    { readonly items: ReadonlyArray<unknown>; readonly next?: string | undefined },
    E,
    R
  >,
  decode: (item: unknown) => Effect.Effect<A, Schema.SchemaError>,
) =>
  Effect.gen(function* () {
    const items: Array<A> = [];
    const cursors = new Set<string>();
    const encoder = new TextEncoder();
    let bytes = 0;
    let cursor: string | undefined;
    for (let pageNumber = 0; pageNumber < remoteDiscoveryLimits.maxPages; pageNumber += 1) {
      const answered = yield* page(cursor);
      bytes += encoder.encode(JSON.stringify(answered.items)).byteLength;
      if (bytes > remoteAnswerBytes)
        return yield* new RemoteRefused({
          message: `The remote server's ${method} pages passed ${remoteAnswerBytes} bytes together`,
        });
      if (items.length + answered.items.length > remoteDiscoveryLimits.maxItems)
        return yield* new RemoteRefused({
          message: `The remote server's ${method} listed more than ${remoteDiscoveryLimits.maxItems} items`,
        });
      for (const item of answered.items) items.push(yield* decode(item));
      if (answered.next === undefined) return items as ReadonlyArray<A>;
      if (cursors.has(answered.next))
        return yield* new RemoteRefused({
          message: `The remote server's ${method} repeated a cursor`,
        });
      cursors.add((cursor = answered.next));
    }
    return yield* new RemoteRefused({
      message: `The remote server's ${method} went past ${remoteDiscoveryLimits.maxPages} pages`,
    });
  }).pipe(withinDeadline(method));

/** An answer that has no body by its status or method, which a rebuilt answer could not carry. */
const bodyless = (response: HttpClientResponse.HttpClientResponse) =>
  response.status < 200 ||
  response.status === 204 ||
  response.status === 205 ||
  response.status === 304 ||
  response.request.method === "HEAD";

/** How long ending a 2025-11-25 session may take after its answer is in. */
const sessionCloseDeadline: Duration.Input = "10 seconds";

const boundedNesting = (
  http: HttpClient.HttpClient,
  refused: { message?: string | undefined },
): HttpClient.HttpClient =>
  HttpClient.transformResponse(
    http,
    Effect.map((response) => {
      const type = (response.headers["content-type"] ?? "").toLowerCase();
      const eventStream = type.includes("text/event-stream");
      if (bodyless(response) || (!eventStream && !type.includes("json"))) return response;
      const method = response.request.headers["mcp-method"] ?? "the request";
      const refuse = () => {
        refused.message = tooDeep(method);
        return new RemoteRefused({ message: refused.message });
      };
      const checked = (raw: string) =>
        Effect.try(() => JSON.parse(raw) as unknown).pipe(
          Effect.option,
          Effect.flatMap((parsed) =>
            Option.isSome(parsed) && !nestsWithin(parsed.value)
              ? Effect.fail(refuse())
              : Effect.void,
          ),
        );
      const text = response.stream.pipe(
        Stream.mapError((error): HttpClientError.HttpClientError | RemoteRefused => error),
        Stream.limitBytes<HttpClientError.HttpClientError | RemoteRefused, never>(
          remoteAnswerBytes,
          () =>
            Stream.fail(
              new RemoteRefused({
                message: `The answer to ${method} passed ${remoteAnswerBytes} bytes`,
              }),
            ),
        ),
        Stream.decodeText(),
      );
      const body = eventStream
        ? Stream.suspend(() => {
            const data: Array<string> = [];
            return Stream.mapEffect(Stream.splitLines(text), (line: string) => {
              if (line.startsWith("data:")) data.push(line.slice("data:".length).trim());
              else if (line.trim() === "" && data.length > 0) {
                const raw = data.join("\n");
                data.length = 0;
                return Effect.as(checked(raw), `${line}\n`);
              }
              return Effect.succeed(`${line}\n`);
            });
          })
        : Stream.fromEffect(
            Effect.flatMap(Stream.mkString(text), (raw) => Effect.as(checked(raw), raw)),
          );
      return HttpClientResponse.fromWeb(
        response.request,
        new Response(Stream.toReadableStream(Stream.encodeText(body)), {
          status: response.status,
          headers: response.headers,
        }),
      );
    }),
  );

/**
 * The exchange's answer, read as it arrives: each message of an event stream in turn, every
 * notification before the answer handed to `notice`, the answer to "apps-exchange" returned.
 */
const readAnswer = (
  method: string,
  answered: HttpClientResponse.HttpClientResponse,
  notice: Notice,
  answerId = "apps-exchange",
) =>
  Effect.gen(function* () {
    const found: { done: boolean; result?: unknown; error?: unknown } = { done: false };
    const take = (raw: string) =>
      Effect.gen(function* () {
        if (found.done || raw.trim() === "") return;
        const message = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Exchanged))(raw);
        if (!nestsWithin(message)) return yield* new RemoteRefused({ message: tooDeep(method) });
        if (message.method !== undefined && message.id === undefined)
          return yield* notice({ method: message.method, params: message.params ?? {} });
        if (message.id !== answerId) return;
        found.done = true;
        found.result = message.result;
        found.error = message.error;
      });
    const type = answered.headers["content-type"] ?? "";
    const body = answered.stream.pipe(
      Stream.mapError((error): HttpClientError.HttpClientError | RemoteRefused => error),
      Stream.limitBytes<HttpClientError.HttpClientError | RemoteRefused, never>(
        remoteAnswerBytes,
        () =>
          Stream.fail(
            new RemoteRefused({
              message: `The answer to ${method} passed ${remoteAnswerBytes} bytes`,
            }),
          ),
      ),
      Stream.decodeText(),
    );
    if (!type.includes("text/event-stream")) yield* take(yield* Stream.mkString(body));
    else {
      const data: Array<string> = [];
      yield* body.pipe(
        Stream.splitLines,
        Stream.mapEffect((line) => {
          if (line.startsWith("data:")) {
            data.push(line.slice("data:".length).trim());
            return Effect.void;
          }
          if (line.trim() !== "" || data.length === 0) return Effect.void;
          const raw = data.join("\n");
          data.length = 0;
          return take(raw);
        }),
        Stream.takeUntil(() => found.done),
        Stream.runDrain,
      );
      if (!found.done && data.length > 0) yield* take(data.join("\n"));
    }
    if (!found.done)
      return yield* Effect.fail(new RemoteRefused({ message: `No answer to ${method}` }));
    if (found.error !== undefined)
      return yield* Effect.fail(new RemoteRefused({ message: JSON.stringify(found.error) }));
    return found.result;
  });

class RemoteRefused extends Schema.TaggedError<RemoteRefused>()("RemoteRefused", {
  message: Schema.String,
}) {}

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

/**
 * What kind of failure the remote server's answer was, from its HTTP status
 * alone, as today's format classifies a service's failure. Nothing the remote
 * server or the transport wrote reaches the caller.
 */
export type RemoteFailureKind = Provider.CheckKind | "failed";

const statusOnly = (status: number, headers: Readonly<Record<string, string>>) =>
  Provider.statusKind(
    HttpClientResponse.fromWeb(
      HttpClientRequest.get("http://status.internal/"),
      new Response(null, { status, headers: { ...headers } }),
    ),
  ) ?? "failed";

const failureKind = (error: unknown): RemoteFailureKind => {
  if (Predicate.isTagged(error, "McpClientError") && Predicate.hasProperty(error, "reason")) {
    const reason = error.reason;
    if (Predicate.isTagged(reason, "HttpError") && Predicate.hasProperty(reason, "status"))
      return statusOnly(Number(reason.status), {
        ...(Predicate.hasProperty(reason, "retryAfter") && typeof reason.retryAfter === "string"
          ? { "retry-after": reason.retryAfter }
          : {}),
        ...(Predicate.hasProperty(reason, "wwwAuthenticate") &&
        typeof reason.wwwAuthenticate === "string"
          ? { "www-authenticate": reason.wwwAuthenticate }
          : {}),
      });
    return Predicate.isTagged(reason, "TransportError") ||
      Predicate.isTagged(reason, "ClosedError") ||
      Predicate.isTagged(reason, "TimeoutError")
      ? "unavailable"
      : "failed";
  }
  return SameOriginHttp.failureKind(error);
};

const remoteAnswer = (error: unknown): string | undefined =>
  Predicate.isTagged(error, "McpClientError") &&
  Predicate.hasProperty(error, "reason") &&
  Predicate.isTagged(error.reason, "ProtocolError") &&
  Predicate.hasProperty(error.reason, "code") &&
  typeof error.reason.code === "number" &&
  Predicate.hasProperty(error.reason, "message") &&
  typeof error.reason.message === "string"
    ? error.reason.message
    : Predicate.isTagged(error, "RemoteRefused") && Predicate.hasProperty(error, "message")
      ? String(error.message)
      : undefined;

/** The schema issue behind a remote answer that did not decode, from Effect's client or our own read. */
const decodeIssue = (error: unknown): SchemaIssue.Issue | undefined => {
  const schemaError =
    Predicate.isTagged(error, "McpClientError") &&
    Predicate.hasProperty(error, "reason") &&
    Predicate.isTagged(error.reason, "ValidationError") &&
    Predicate.hasProperty(error.reason, "cause")
      ? error.reason.cause
      : error;
  return Schema.isSchemaError(schemaError) ? schemaError.issue : undefined;
};

/** A path segment as written in the warning: an index, or a name; anything else is `*`. */
const segment = (key: PropertyKey) =>
  typeof key === "number"
    ? `[${key}]`
    : typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(key)
      ? key
      : "*";

/** Where each issue is, and whether it is a missing key; never a value the remote sent. */
const issuePaths = (
  issue: SchemaIssue.Issue,
  at: ReadonlyArray<PropertyKey> = [],
): Array<{ readonly path: string; readonly missing: boolean }> => {
  switch (issue._tag) {
    case "Pointer":
      return issuePaths(issue.issue, [...at, ...issue.path]);
    case "Filter":
    case "Encoding":
      return issuePaths(issue.issue, at);
    case "Composite":
    case "AnyOf":
      return issue.issues.flatMap((inner) => issuePaths(inner, at));
    default:
      return [
        {
          path: at.map(segment).join(".").replaceAll(".[", "[") || "(the answer)",
          missing: issue._tag === "MissingKey",
        },
      ];
  }
};

/**
 * Beside a part's failed listing, a warning naming the fields of the remote's answer that did
 * not decode, by path only, so an author can tell a field the protocol requires was missing.
 */
const warnUndecoded = (label: string, method: string) => (error: unknown) => {
  const issue = decodeIssue(error);
  if (issue === undefined) return Effect.void;
  const paths = issuePaths(issue);
  const missing = [...new Set(paths.filter((at) => at.missing).map((at) => at.path))];
  const refused = [...new Set(paths.filter((at) => !at.missing).map((at) => at.path))];
  return Effect.logWarning(
    [
      ...(missing.length === 0
        ? []
        : [
            `The remote MCP server under ${label} answered ${method} without fields the protocol requires: ${missing.join(", ")}`,
          ]),
      ...(refused.length === 0
        ? []
        : [
            `The remote MCP server under ${label} answered ${method} with fields the protocol does not accept: ${refused.join(", ")}`,
          ]),
    ].join("; "),
  );
};

const listFailedText = (label: string, what: string, error: unknown) =>
  `The remote MCP server under ${label} did not ${what} (${failureKind(error)})`;

const failedText = (label: string, what: string, error: unknown) => {
  const answer = remoteAnswer(error);
  const said = `The remote MCP server under ${label} did not ${what} (${failureKind(error)})`;
  return answer === undefined ? said : `${said}: ${answer}`;
};

const KeptInstructions = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.optional(Schema.String),
    text: Schema.String,
    icons: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
);

const EXECUTOR_META_PREFIX = "io.executor/";

const withoutExecutorMeta = (tool: McpSchema.Tool) => {
  if (tool._meta === undefined) return tool;
  const kept = Object.fromEntries(
    Object.entries(tool._meta).filter(([key]) => !key.startsWith(EXECUTOR_META_PREFIX)),
  );
  return new McpSchema.Tool({
    ...tool,
    _meta: Object.keys(kept).length === 0 ? undefined : kept,
  });
};

const listed = (prefix: string | undefined, tool: McpSchema.Tool) =>
  new McpSchema.Tool({
    ...tool,
    name: prefix === undefined ? tool.name : `${prefix}.${tool.name}`,
    description: tool.description ?? tool.title ?? tool.name,
  });

/**
 * The client code every request to a remote server goes through, for a part and for an account
 * check alike: the author's client, redirects followed by hand only on `url`'s origin, account
 * errors kept for the caller, McpClient for what it speaks and a hand-written exchange for the rest.
 */
/** The capabilities a request forwards to the remote server: the caller's own extensions, nothing more. */
type CallerCapabilities = { readonly extensions?: Readonly<Record<string, unknown>> };

/**
 * The extension capabilities the current caller declared, read from Effect's request context
 * inside its dispatch; empty when there is none or the caller declared none.
 */
const callerCapabilities: Effect.Effect<CallerCapabilities> = Effect.map(
  Effect.serviceOption(McpSchema.McpRequestContext),
  (context) => {
    if (Option.isNone(context)) return {};
    const extensions = context.value.clientCapabilities.extensions;
    return extensions === undefined || Object.keys(extensions).length === 0 ? {} : { extensions };
  },
);

const decodeCallBuild = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ build: Schema.optional(Schema.String) })),
);

const decodeCallRevision = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ revision: Schema.optional(Schema.String) })),
);

const ListedRevisions = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

const definitionRevision = (tool: McpSchema.Tool) =>
  CatalogStore.revisionOf(
    JSON.stringify([
      tool.name,
      tool.inputSchema,
      tool.outputSchema ?? null,
      tool.annotations ?? null,
    ]),
  );

const changedSinceListed = (name: string) =>
  McpSchema.CallToolResult.make({
    isError: true,
    content: [
      McpSchema.TextContent.make({
        type: "text",
        text: `The tool ${name} changed since it was listed`,
      }),
    ],
  });

const states = sealedStates("apps/remote-mcp/state-key");

const AskedInput = Schema.Struct({
  resultType: Schema.Literal("input_required"),
  inputRequests: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  requestState: Schema.optional(Schema.String),
});

/**
 * A remote call's answer as the caller gets it: Effect's own `InputRequired` when the remote
 * server asks for input (2026-07-28), its result otherwise.
 */
const callAnswer = (answered: unknown) =>
  Effect.gen(function* () {
    const asked = Schema.decodeUnknownOption(AskedInput)(answered);
    if (Option.isSome(asked)) {
      const { inputRequests, requestState } = asked.value;
      return new McpSchema.InputRequired(
        (inputRequests === undefined
          ? { requestState: requestState ?? "" }
          : {
              inputRequests: inputRequests as Readonly<Record<string, McpSchema.McpInputRequest>>,
              ...(requestState === undefined ? {} : { requestState }),
            }) as ConstructorParameters<typeof McpSchema.InputRequired>[0],
      );
    }
    return yield* Schema.decodeUnknownEffect(McpSchema.CallToolResult)(answered);
  });

/**
 * A continuation the caller is sending: the request state and input responses Effect read from
 * the caller's request, handed to the remote server as they came. `undefined` for a first call.
 */
const callerContinuing = Effect.map(
  Effect.serviceOption(McpSchema.McpRequestContext),
  (context) => {
    if (Option.isNone(context)) return undefined;
    const { requestState, inputResponses } = context.value;
    return requestState === undefined && inputResponses === undefined
      ? undefined
      : {
          ...(requestState === undefined ? {} : { requestState }),
          ...(inputResponses === undefined ? {} : { inputResponses }),
        };
  },
);

const ResourcePage = Schema.Struct({
  resources: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String),
});

const TemplatePage = Schema.Struct({
  resourceTemplates: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String),
});

/** Whether a URI is one of a template's: each `{name}` stands for one segment, `{+name}` for any text. */
const fromTemplate = (template: string, uri: string) => {
  const pattern = template
    .split(/(\{[^}]+\})/u)
    .map((piece) =>
      piece.startsWith("{+")
        ? ".+"
        : piece.startsWith("{")
          ? "[^/]+"
          : piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
    )
    .join("");
  return new RegExp(`^${pattern}$`, "u").test(uri);
};

/**
 * Whether a listed tool must run as a task, which a plain `tools/call` cannot do: Effect's client
 * leaves such a tool out of its listing, and a listing by hand leaves it out too.
 */
const requiresTask = (tool: unknown) =>
  Predicate.isReadonlyObject(tool) &&
  Predicate.hasProperty(tool, "execution") &&
  Predicate.isReadonlyObject(tool.execution) &&
  Predicate.hasProperty(tool.execution, "taskSupport") &&
  tool.execution.taskSupport === "required";

const ListedPage = Schema.Struct({
  tools: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String),
});

const remoteClient = <R>(
  url: string,
  label: string,
  clientName: string,
  chosen: Effect.Effect<RemoteHttp, Session.NoSession | Accounts.AccountError, R>,
  memory: Effect.Effect<RevisionMemory | undefined, never, R>,
) => {
  const origin = new URL(url).origin;
  const requested = Effect.flatMap(chosen, (author) =>
    SameOriginHttp.sameOrigin(author, origin, label, "RemoteMcp.proxy"),
  );
  const handshake = (revision: RemoteRevision, http: HttpClient.HttpClient) =>
    Layer.build(
      McpClient.layerHttp({
        name: clientName,
        version: "1.0.0",
        url,
        protocol: adapterOf(revision),
        discoveryLimits: remoteDiscoveryLimits,
        maxMessageBytes: remoteMaxMessageBytes,
      }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http))),
    );
  const negotiated = (http: HttpClient.HttpClient, remembered: RevisionMemory | undefined) =>
    Effect.gen(function* () {
      const known = remembered === undefined ? undefined : yield* remembered.recall;
      if (known !== undefined) {
        const opened = yield* Effect.exit(handshake(known, http));
        if (Exit.isSuccess(opened)) return { client: opened.value, revision: known };
        if (!Cause.hasFails(opened.cause) || !mismatched(Cause.squash(opened.cause)))
          return yield* Effect.failCause(opened.cause);
        if (remembered !== undefined) yield* remembered.forget;
      }
      const [newest, older] = remoteRevisions;
      const modern = yield* Effect.exit(handshake(newest, http));
      if (Exit.isSuccess(modern)) {
        if (remembered !== undefined) yield* remembered.keep(newest);
        return { client: modern.value, revision: newest as RemoteRevision };
      }
      if (!Cause.hasFails(modern.cause) || !mismatched(Cause.squash(modern.cause)))
        return yield* Effect.failCause(modern.cause);
      const legacy = yield* handshake(older, http);
      if (remembered !== undefined) yield* remembered.keep(older);
      return { client: legacy, revision: older as RemoteRevision };
    });
  /**
   * The one way to agree a revision with the remote: through the depth check and within the
   * handshake's deadline, with a refusal of the check reported as the exchange's own.
   */
  const negotiate = (
    http: HttpClient.HttpClient,
    remembered: RevisionMemory | undefined,
    refused: { message?: string | undefined } = {},
  ) =>
    negotiated(boundedNesting(http, refused), remembered).pipe(
      withinDeadline("initialize"),
      Effect.mapError((error) =>
        refused.message === undefined ? error : new RemoteRefused({ message: refused.message }),
      ),
    );
  const connected = <A, E>(
    method: string,
    work: (client: McpClient.McpClient) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      const { http, surfaced } = yield* requested;
      const remembered = yield* memory;
      const refused: { message?: string | undefined } = {};
      return yield* Effect.gen(function* () {
        const { client } = yield* negotiate(http, remembered, refused);
        return yield* Effect.flatMap(McpClient.McpClient, work).pipe(
          Effect.provideContext(client),
          withinDeadline(method),
        );
      }).pipe(
        Effect.mapError((error) =>
          refused.message === undefined ? error : new RemoteRefused({ message: refused.message }),
        ),
        scopedWithCloseDeadline,
        surfaced,
      );
    });
  const legacyExchange = (
    given: HttpClient.HttpClient,
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    notice: Notice,
  ) =>
    Effect.gen(function* () {
      const http = HttpClient.filterStatusOk(given);
      const post = (message: object, session: string | undefined) =>
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            ...(session === undefined
              ? {}
              : { "mcp-session-id": session, "mcp-protocol-version": "2025-11-25" }),
          }),
          HttpClientRequest.bodyText(
            JSON.stringify({ jsonrpc: "2.0", ...message }),
            "application/json",
          ),
        );
      const session = yield* Effect.gen(function* () {
        const opened = yield* http.execute(
          post(
            {
              id: "apps-open",
              method: "initialize",
              params: {
                protocolVersion: "2025-11-25",
                capabilities,
                clientInfo: { name: clientName, version: "1.0.0" },
              },
            },
            undefined,
          ),
        );
        yield* readAnswer("initialize", opened, ignoreNotices, "apps-open");
        return opened.headers["mcp-session-id"];
      }).pipe(withinDeadline("initialize"));
      const close =
        session === undefined
          ? Effect.void
          : http
              .execute(
                HttpClientRequest.make("DELETE")(url).pipe(
                  HttpClientRequest.setHeaders({ "mcp-session-id": session }),
                ),
              )
              .pipe(Effect.timeout(sessionCloseDeadline), Effect.ignore);
      return yield* Effect.gen(function* () {
        yield* http.execute(post({ method: "notifications/initialized" }, session));
        const answered = yield* http.execute(
          post({ id: "apps-exchange", method, params }, session),
        );
        return yield* readAnswer(method, answered, notice);
      }).pipe(Effect.ensuring(close));
    });
  const modernExchange = (
    given: HttpClient.HttpClient,
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    notice: Notice,
  ) =>
    Effect.flatMap(
      HttpClient.filterStatusOk(given).execute(
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": method,
          }),
          HttpClientRequest.bodyText(
            JSON.stringify({
              jsonrpc: "2.0",
              id: "apps-exchange",
              method,
              params: {
                ...params,
                _meta: {
                  ...(Predicate.isReadonlyObject(params._meta) ? params._meta : {}),
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": capabilities,
                },
              },
            }),
            "application/json",
          ),
        ),
      ),
      (answered) => readAnswer(method, answered, notice),
    );
  const exchangeAt = (
    http: HttpClient.HttpClient,
    revision: RemoteRevision,
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    notice: Notice,
  ) =>
    (revision === "2026-07-28"
      ? modernExchange(http, method, params, capabilities, notice)
      : legacyExchange(http, method, params, capabilities, notice)
    ).pipe(withinDeadline(method));
  const unsupportedVersion = (error: unknown) =>
    Predicate.isTagged(error, "RemoteRefused") &&
    Predicate.hasProperty(error, "message") &&
    String(error.message).includes('"code":-32022');
  const exchanged = (
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities = {},
    notice: Notice = ignoreNotices,
  ) =>
    Effect.flatMap(requested, ({ http, surfaced }) =>
      surfaced(
        Effect.gen(function* () {
          const remembered = yield* memory;
          const known = remembered === undefined ? undefined : yield* remembered.recall;
          const revisionNow =
            known ?? (yield* scopedWithCloseDeadline(negotiate(http, remembered))).revision;
          return yield* exchangeAt(http, revisionNow, method, params, capabilities, notice).pipe(
            Effect.catchIf(unsupportedVersion, () =>
              Effect.gen(function* () {
                if (remembered !== undefined) yield* remembered.forget;
                const again = yield* scopedWithCloseDeadline(negotiate(http, remembered));
                return yield* exchangeAt(
                  http,
                  again.revision,
                  method,
                  params,
                  capabilities,
                  notice,
                );
              }),
            ),
          );
        }),
      ),
    );
  const spoken = Effect.flatMap(requested, ({ http, surfaced }) =>
    surfaced(
      Effect.gen(function* () {
        const remembered = yield* memory;
        const known = remembered === undefined ? undefined : yield* remembered.recall;
        return known ?? (yield* scopedWithCloseDeadline(negotiate(http, remembered))).revision;
      }),
    ),
  );
  return { connected, exchanged, spoken };
};

/**
 * A part of the app's MCP server that proxies a remote MCP server, read on each
 * request as the caller. It forwards tools today; other kinds follow.
 *
 * **Details**
 *
 * - `tools/list` lists the remote server's tools under `prefix`. With no caller
 *   (a member's account and nobody signed in), the listing fails with code
 *   {@link CALLER_REQUIRED_CODE} and `data.reason` `"caller-required"`, which
 *   tells Executor the app's tools differ per member. A caller who has not
 *   linked the account, or whose account needs reconnecting, sees none of this
 *   part's tools, and the other parts still list.
 * - `tools/call` forwards a name under `prefix` to the remote server without
 *   listing. With no linked account it answers an error result whose
 *   `structuredContent` is `{ _tag: "NotLinked" | "NeedsReconnection",
 *   account, owner, url }`, `url` being the page to link or reconnect the
 *   account when Executor gives one.
 * - A tool is read-only exactly when the remote server says `readOnlyHint: true`,
 *   as in today's format and the MCP specification; `destructiveHint` never
 *   makes a tool read-only or not. A tool without a description is described by
 *   its title, then its name.
 * - Credentials: the part sends what `http` puts on the request. An account's
 *   `http` attaches its token and, on a 401, reports it and sends once more
 *   with a renewed one. A secret the author places on requests themselves (a
 *   header or a query parameter from `account.credential`) gets no such retry:
 *   report a refused one with `account.reportRejected(token)`.
 * - Redirects: the part follows a 301, 302, 307 or 308 itself, keeping the
 *   method and body, when it stays on `url`'s origin, up to three times. One
 *   to another origin is not followed: the request fails, and the app's log
 *   names the origin it pointed to, so the author can correct `url`. Every
 *   request asks Effect's fetch client for `redirect: "manual"`, so a member's
 *   credential is never sent to another origin. An author's own `http` that
 *   does not use Effect's fetch client must keep to that origin itself.
 * - Failures: a remote server's failure reaches the caller as a fixed text
 *   naming the part and a {@link RemoteFailureKind} read from the HTTP status
 *   (`unauthorized`, `forbidden`, `rate_limited`, `unavailable`, `failed`); a
 *   failed listing's `data` carries the same `kind`. A JSON-RPC error the
 *   remote server answered follows it, as the remote server's own answer to
 *   the caller; the HTTP and transport text never does, as it can carry
 *   request details.
 * - Discovery carries the remote server's instructions, as the caller, after
 *   the app's own and only once Effect has answered the discovery: under a
 *   `## <prefix>: <title>` heading (`## <prefix>` without a title, `## <title>`
 *   or nothing for a part without a prefix). A caller who has not linked the
 *   account, or nobody signed in, gets none of them; a remote with no
 *   instructions adds nothing. Each part adds at most
 *   `McpServer.PART_INSTRUCTIONS_LIMIT` characters, and says what was left out.
 * - Revisions: the part asks a remote server for 2026-07-28 first and falls
 *   back to 2025-11-25, and remembers which it speaks by its address in the
 *   app's `KeyValueStore` for {@link REVISION_LIFETIME_MS}. A handshake that
 *   fails as a mismatch (see `mismatched`: Effect refusing the answered version,
 *   a JSON-RPC -32022 or -32601, or an HTTP 400, 404, 405, 406 or 415) forgets
 *   it and asks again, once; nothing that already reached a tool is sent again.
 * - Names: tools registered the ordinary way (`McpServer.toolkit`) come first
 *   and keep their names. A name under a part's prefix belongs to that part. A
 *   part without a prefix takes every other name. Two parts without a prefix in
 *   one server, or two with the same prefix, cannot be told apart at call
 *   time, so the app fails to start, saying so.
 */
export const proxy = <R = never>(
  options: Options<R>,
): Layer.Layer<
  never,
  never,
  McpServer.ToolCatalogs | HttpClient.HttpClient | KeyValueStore.KeyValueStore | R
> => {
  if (options.prefix !== undefined && !prefixPattern.test(options.prefix))
    throw new Error(
      `RemoteMcp.proxy: "${options.prefix}" must start with a letter or _ and hold no dot`,
    );
  const { prefix, url } = options;
  const label =
    prefix === undefined ? `${new URL(url).origin}${new URL(url).pathname}` : `"${prefix}"`;
  const { connected, exchanged, spoken } = remoteClient<
    R | HttpClient.HttpClient | KeyValueStore.KeyValueStore
  >(
    url,
    label,
    `apps-remote-${prefix ?? "unprefixed"}`,
    options.http ??
      (HttpClient.HttpClient as Effect.Effect<RemoteHttp, never, HttpClient.HttpClient>),
    revisionMemory(url),
  );
  const claimed = Effect.gen(function* () {
    const catalogs = yield* McpServer.ToolCatalogs;
    const own = prefix ?? null;
    if (catalogs.prefixes.includes(own))
      return yield* Effect.die(
        new Error(
          own === null
            ? "RemoteMcp.proxy: two parts without a prefix in one MCP server cannot be told apart at call time; give at least one of them a prefix"
            : `RemoteMcp.proxy: two parts with the prefix "${own}" in one MCP server cannot be told apart at call time; give each its own`,
        ),
      );
    catalogs.prefixes.push(own);
    const services = yield* residentContext<KeyValueStore.KeyValueStore | R>();
    catalogs.instructions.push({
      prefix: own,
      read: Effect.gen(function* () {
        const raw = yield* (yield* KeyValueStore.KeyValueStore).get(yield* instructionsKey);
        if (raw === undefined) return undefined;
        const kept = yield* Schema.decodeUnknownEffect(KeptInstructions)(raw);
        return {
          title: options.description ?? kept.title,
          text: kept.text,
          icons: kept.icons as ReadonlyArray<McpSchema.Icon> | undefined,
        };
      }).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.provideContext(services),
      ) as Effect.Effect<
        | {
            readonly title: string | undefined;
            readonly text: string;
            readonly icons?: ReadonlyArray<McpSchema.Icon> | undefined;
          }
        | undefined
      >,
    });
    return catalogs.prefixes;
  });
  const revisionsKey = Effect.map(
    Session.current,
    (session) => `apps/remote-mcp/revisions/${url}/${prefix ?? ""}/${session.user.id}`,
  );
  const keepRevisions = (tools: ReadonlyArray<McpSchema.Tool>) =>
    Effect.gen(function* () {
      const revisions = yield* Effect.forEach(tools, (tool) =>
        Effect.map(definitionRevision(tool), (revision) => [tool.name, revision] as const),
      );
      const store = yield* KeyValueStore.KeyValueStore;
      const key = yield* revisionsKey;
      yield* store.set(key, JSON.stringify(Object.fromEntries(revisions)));
      return new Map(revisions);
    });
  const listedRevisionOf = (remote: string) =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const raw = yield* store.get(yield* revisionsKey);
      if (raw === undefined) return undefined;
      const kept = yield* Schema.decodeUnknownEffect(ListedRevisions)(raw);
      return kept[remote];
    }).pipe(Effect.orElseSucceed(() => undefined));
  const calledRevision = Effect.map(
    Effect.serviceOption(HttpServerRequest.HttpServerRequest),
    (request) =>
      Option.isNone(request)
        ? undefined
        : Option.match(decodeCallRevision(request.value.headers[CALL_HEADER] ?? ""), {
            onNone: () => undefined,
            onSome: (call) => call.revision,
          }),
  );
  const instructionsKey = Effect.map(
    Session.current,
    (session) => `apps/remote-mcp/instructions/${url}/${prefix ?? ""}/${session.user.id}`,
  );
  const keepInstructions = (
    store: KeyValueStore.KeyValueStore,
    key: Option.Option<string>,
    client: McpClient.McpClient,
  ) =>
    Option.isNone(key)
      ? Effect.void
      : (client.instructions === undefined && client.serverInfo?.icons === undefined
          ? store.remove(key.value)
          : store.set(
              key.value,
              JSON.stringify({
                title: client.serverInfo?.title,
                text: client.instructions ?? "",
                icons: client.serverInfo?.icons,
              }),
            )
        ).pipe(Effect.ignore);
  const listedKeeping = Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const key = yield* Effect.option(instructionsKey);
    return yield* connected("tools/list", (client) =>
      Effect.tap(client.listTools(), () => keepInstructions(store, key, client)),
    );
  });
  const owns = (prefixes: ReadonlyArray<string | null>, name: string) =>
    prefix !== undefined
      ? name.startsWith(`${prefix}.`)
      : !prefixes.some((other) => other !== null && name.startsWith(`${other}.`));
  const remoteName = (name: string) =>
    prefix === undefined ? name : name.slice(prefix.length + 1);
  const reported = { provided: false };
  const reportProvided = (tools: ReadonlyArray<McpSchema.Tool>) =>
    Effect.suspend(() => {
      if (reported.provided || tools.length === 0) return Effect.void;
      reported.provided = true;
      const unused = Parts.unusedProvided(options.provided, tools);
      return unused.length === 0
        ? Effect.void
        : Effect.logWarning(
            `RemoteMcp.proxy: the part under ${label} provides ${unused.join(", ")}, which no tool it lists takes`,
          );
    });
  /**
   * The remote server's tools as a caller who declared `capabilities` sees them, which Effect's
   * client cannot ask for: it declares only the extensions it implements. Like Effect's client,
   * it leaves out a tool that must run as a task (`execution.taskSupport: "required"`), which a
   * plain call cannot run, and keeps the remote server's instructions from a discovery of its own.
   */
  const listedThrough = (capabilities: CallerCapabilities) =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const key = yield* Effect.option(instructionsKey);
      const tools = scanned(
        "tools/list",
        (cursor) =>
          exchanged("tools/list", cursor === undefined ? {} : { cursor }, capabilities).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(ListedPage)),
            Effect.map((page) => ({
              items: page.tools.filter((tool) => !requiresTask(tool)),
              next: page.nextCursor,
            })),
          ),
        Schema.decodeUnknownEffect(McpSchema.Tool),
      );
      if (Option.isNone(key)) return yield* tools;
      const [listed] = yield* Effect.all(
        [tools, connected("server/discover", (client) => keepInstructions(store, key, client))],
        { concurrency: 2 },
      );
      return listed;
    });
  const remoteTools = Effect.flatMap(callerCapabilities, (capabilities) =>
    capabilities.extensions === undefined ? listedKeeping : listedThrough(capabilities),
  );
  const callScope = (name: string, args: Readonly<Record<string, unknown>>) =>
    Effect.gen(function* () {
      const session = yield* Effect.option(Session.current);
      const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
      const build = Option.match(request, {
        onNone: () => "",
        onSome: (found) =>
          Option.match(decodeCallBuild(found.headers[CALL_HEADER] ?? ""), {
            onNone: () => "",
            onSome: (call) => call.build ?? "",
          }),
      });
      const user = Option.isSome(session) ? session.value.user.id : "";
      return JSON.stringify([user, build, prefix ?? null, name, args]);
    });
  const exchangedCall = (
    name: string,
    args: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    continuing: Effect.Success<typeof callerContinuing>,
  ) =>
    Effect.gen(function* () {
      const dropped = { count: 0 };
      const scope = yield* callScope(name, args);
      const remoteState =
        continuing?.requestState === undefined
          ? undefined
          : yield* states.unseal(scope, continuing.requestState);
      const answered = yield* exchanged(
        "tools/call",
        {
          name,
          arguments: args,
          ...(remoteState === undefined ? {} : { requestState: remoteState }),
          ...(continuing?.inputResponses === undefined
            ? {}
            : { inputResponses: continuing.inputResponses }),
        },
        capabilities,
        () => Effect.sync(() => void (dropped.count += 1)),
      ).pipe(
        Effect.ensuring(
          Effect.suspend(() =>
            dropped.count === 0
              ? Effect.void
              : Effect.logInfo(
                  `RemoteMcp.proxy: the remote MCP server under ${label} sent ${dropped.count} notifications during ${name}; none is handed on`,
                ),
          ),
        ),
      );
      const answer = yield* callAnswer(answered);
      if (!(answer instanceof McpSchema.InputRequired)) return answer;
      const sealed = yield* states.seal(scope, answer.requestState);
      return new McpSchema.InputRequired(
        (answer.inputRequests === undefined
          ? { requestState: sealed }
          : {
              inputRequests: answer.inputRequests,
              requestState: sealed,
            }) as ConstructorParameters<typeof McpSchema.InputRequired>[0],
      );
    });
  const remoteCall = (name: string, args: Readonly<Record<string, unknown>>) =>
    Effect.flatMap(
      Effect.all([callerCapabilities, callerContinuing, spoken]),
      ([capabilities, continuing, revision]) =>
        continuing !== undefined || revision === "2026-07-28"
          ? exchangedCall(name, args, capabilities, continuing)
          : capabilities.extensions === undefined
            ? connected("tools/call", (client) =>
                client.callTool({
                  tool: new McpSchema.Tool({ name, inputSchema: { type: "object" } }),
                  arguments: args as Record<string, unknown>,
                }),
              )
            : Effect.flatMap(
                exchanged("tools/call", { name, arguments: args }, capabilities),
                callAnswer,
              ),
    );
  const catalogOf = (prefixes: ReadonlyArray<string | null>) =>
    McpServer.toolCatalog({
      approval: (name, args) =>
        !owns(prefixes, name) || !Parts.serves(options.operations, remoteName(name))
          ? Effect.succeed(undefined)
          : Parts.approvalOf(
              options.approval,
              remoteName(name),
              Parts.withoutProvidedValues(options.provided, args),
            ),
      list: Parts.listedWhenLinked(options.http, remoteTools, true).pipe(
        Effect.map((tools) => tools.filter((tool) => Parts.serves(options.operations, tool.name))),
        Effect.tap(reportProvided),
        Effect.flatMap((tools) =>
          Effect.map(
            keepRevisions(tools.map(withoutExecutorMeta)).pipe(
              Effect.orElseSucceed(() => new Map<string, string>()),
            ),
            (revisions) =>
              tools
                .map((tool) => {
                  const revision = revisions.get(tool.name);
                  const kept = withoutExecutorMeta(tool);
                  return listed(
                    prefix,
                    Parts.markedForApproval(
                      options.approval,
                      Parts.withoutProvided(
                        options.provided,
                        revision === undefined
                          ? kept
                          : new McpSchema.Tool({
                              ...kept,
                              _meta: { ...kept._meta, [Parts.REVISION_META]: revision },
                            }),
                      ),
                    ),
                  );
                })
                .filter((tool) => owns(prefixes, tool.name)),
          ),
        ),
        Effect.tapError(warnUndecoded(label, "tools/list")),
        Effect.catch((error) =>
          error._tag === "NoSession"
            ? Effect.fail(
                new McpSchema.McpErrorBase({
                  code: CALLER_REQUIRED_CODE,
                  message: error.message,
                  data: { reason: "caller-required", prefix: prefix ?? null },
                }),
              )
            : error._tag === "NotLinked"
              ? Effect.succeed([])
              : error._tag === "NeedsReconnection"
                ? Effect.fail(
                    new McpSchema.McpErrorBase({
                      code: McpSchema.INTERNAL_ERROR_CODE,
                      message: `The account behind ${label} needs reconnecting`,
                      data: {
                        reason: "remote-failed",
                        kind: "needs-reconnection",
                        prefix: prefix ?? null,
                      },
                    }),
                  )
                : Effect.fail(
                    new McpSchema.McpErrorBase({
                      code: McpSchema.INTERNAL_ERROR_CODE,
                      message: listFailedText(label, "list its tools", error),
                      data: {
                        reason: "remote-failed",
                        kind: failureKind(error),
                        prefix: prefix ?? null,
                      },
                    }),
                  ),
        ),
      ),
      call: (name, args) =>
        !owns(prefixes, name) || !Parts.serves(options.operations, remoteName(name))
          ? Effect.succeed(undefined)
          : Effect.gen(function* () {
              const called = yield* calledRevision;
              const listedRevision =
                called === undefined ? undefined : yield* listedRevisionOf(remoteName(name));
              if (listedRevision !== undefined && listedRevision !== called)
                return changedSinceListed(name);
              const sent = yield* Parts.withProvided(options.provided, args);
              return yield* remoteCall(remoteName(name), sent);
            }).pipe(
              Effect.catch(
                (
                  error,
                ): Effect.Effect<
                  McpSchema.CallToolResult,
                  McpSchema.InternalError | McpSchema.InvalidParams
                > =>
                  error._tag === "InvalidParams"
                    ? Effect.fail(error)
                    : error._tag === "NotLinked" || error._tag === "NeedsReconnection"
                      ? Effect.succeed(linkFailure(error))
                      : Effect.fail(
                          new McpSchema.InternalError({
                            message:
                              error._tag === "NoSession"
                                ? error.message
                                : failedText(label, `run ${name}`, error),
                          }),
                        ),
              ),
            ),
    });
  const pages = <A>(
    method: string,
    field: "resources" | "resourceTemplates",
    capabilities: CallerCapabilities,
    decode: (item: unknown) => Effect.Effect<A, Schema.SchemaError>,
  ) =>
    scanned(
      method,
      (cursor) =>
        Effect.flatMap(
          exchanged(method, cursor === undefined ? {} : { cursor }, capabilities),
          (answered) =>
            field === "resources"
              ? Schema.decodeUnknownEffect(ResourcePage)(answered).pipe(
                  Effect.map((page) => ({ items: page.resources, next: page.nextCursor })),
                )
              : Schema.decodeUnknownEffect(TemplatePage)(answered).pipe(
                  Effect.map((page) => ({ items: page.resourceTemplates, next: page.nextCursor })),
                ),
        ),
      decode,
    );
  const remoteResources = Effect.flatMap(callerCapabilities, (capabilities) =>
    capabilities.extensions === undefined
      ? connected("resources/list", (client) => client.listResources())
      : pages("resources/list", "resources", capabilities, (item) =>
          Schema.decodeUnknownEffect(McpSchema.Resource)(item),
        ),
  );
  const remoteTemplates = Effect.flatMap(callerCapabilities, (capabilities) =>
    pages("resources/templates/list", "resourceTemplates", capabilities, (item) =>
      Schema.decodeUnknownEffect(McpSchema.ResourceTemplate)(item),
    ),
  );
  const remoteRead = (uri: string) =>
    Effect.flatMap(callerCapabilities, (capabilities) =>
      capabilities.extensions === undefined
        ? connected("resources/read", (client) => client.readResource({ uri }))
        : Effect.flatMap(
            exchanged("resources/read", { uri }, capabilities),
            Schema.decodeUnknownEffect(McpSchema.ReadResourceResult),
          ),
    );
  const listFailure =
    (what: string) => (error: { readonly _tag: string; readonly message: string }) =>
      error._tag === "NoSession"
        ? Effect.fail(
            new McpSchema.McpErrorBase({
              code: CALLER_REQUIRED_CODE,
              message: error.message,
              data: { reason: "caller-required", prefix: prefix ?? null },
            }),
          )
        : error._tag === "NotLinked" || error._tag === "NeedsReconnection"
          ? Effect.succeed([])
          : Effect.fail(
              new McpSchema.McpErrorBase({
                code: McpSchema.INTERNAL_ERROR_CODE,
                message: listFailedText(label, what, error),
                data: { reason: "remote-failed", kind: failureKind(error), prefix: prefix ?? null },
              }),
            );
  const resourcesOf = (resourceParts: () => number) => {
    const ownedStore = Effect.flatMap(Session.current, (session) =>
      CatalogStore.make(`apps/remote-mcp/resources/${url}/${prefix ?? ""}/${session.user.id}`),
    );
    const listedOwned = Effect.gen(function* () {
      const uris = (yield* remoteResources).map((resource) => resource.uri);
      const templates = (yield* remoteTemplates).map((template) => template.uriTemplate);
      const store = yield* ownedStore;
      const revision = yield* CatalogStore.revisionOf(JSON.stringify({ uris, templates }));
      yield* store
        .publish(revision, {
          uris: CatalogStore.bucketize(uris.map((uri) => [uri, true] as const)),
          templates: CatalogStore.paginate(templates),
        })
        .pipe(Effect.ignore);
      return (uri: string) =>
        uris.includes(uri) || templates.some((template) => fromTemplate(template, uri));
    });
    const keptOwned = Effect.gen(function* () {
      const store = yield* ownedStore;
      const pointer = yield* store.pointer;
      if (pointer === undefined) return undefined;
      const uriBuckets = pointer.pieces["uris"] ?? 0;
      const templatePages = pointer.pieces["templates"] ?? 0;
      return (uri: string) =>
        Effect.gen(function* () {
          if (uriBuckets > 0) {
            const bucket = yield* store.piece(
              pointer.revision,
              "uris",
              CatalogStore.bucketOf(uri, uriBuckets),
            );
            if (Predicate.isReadonlyObject(bucket) && Object.hasOwn(bucket, uri)) return true;
          }
          for (let page = 0; page < templatePages; page++) {
            const templates = yield* store.piece(pointer.revision, "templates", page);
            if (
              Array.isArray(templates) &&
              templates.some(
                (template) => typeof template === "string" && fromTemplate(template, uri),
              )
            )
              return true;
          }
          return false;
        });
    }).pipe(Effect.orElseSucceed(() => undefined));
    const owns_ = (uri: string, fresh: boolean) =>
      Effect.gen(function* () {
        const kept = fresh ? undefined : yield* keptOwned;
        if (kept !== undefined) return yield* kept(uri);
        return (yield* listedOwned)(uri);
      });
    return McpServer.resourceCatalog({
      name: label,
      owns: (uri, fresh) =>
        resourceParts() <= 1
          ? Effect.succeed(true)
          : owns_(uri, fresh).pipe(Effect.orElseSucceed(() => false)),
      list: remoteResources.pipe(
        Effect.tapError(warnUndecoded(label, "resources/list")),
        Effect.catch(listFailure("list its resources")),
      ),
      templates: remoteTemplates.pipe(
        Effect.tapError(warnUndecoded(label, "resources/templates/list")),
        Effect.catch(listFailure("list its resource templates")),
      ),
      read: (uri) =>
        Effect.gen(function* () {
          return yield* remoteRead(uri);
        }).pipe(
          Effect.catch((error) =>
            error._tag === "NoSession" ||
            error._tag === "NotLinked" ||
            error._tag === "NeedsReconnection"
              ? Effect.succeed(undefined)
              : Effect.fail(
                  new McpSchema.InternalError({ message: failedText(label, `read ${uri}`, error) }),
                ),
          ),
        ),
    });
  };
  const promptsOf = (prefixes: ReadonlyArray<string | null>) =>
    McpServer.promptCatalog({
      list: connected("prompts/list", (client) => client.listPrompts()).pipe(
        Effect.map((listed) =>
          listed.map(
            (prompt) =>
              new McpSchema.Prompt({
                ...prompt,
                name: prefix === undefined ? prompt.name : `${prefix}.${prompt.name}`,
              }),
          ),
        ),
        Effect.tapError(warnUndecoded(label, "prompts/list")),
        Effect.catch((error) =>
          error._tag === "NoSession"
            ? Effect.fail(
                new McpSchema.McpErrorBase({
                  code: CALLER_REQUIRED_CODE,
                  message: error.message,
                  data: { reason: "caller-required", prefix: prefix ?? null },
                }),
              )
            : error._tag === "NotLinked" || error._tag === "NeedsReconnection"
              ? Effect.succeed([])
              : Effect.fail(
                  new McpSchema.McpErrorBase({
                    code: McpSchema.INTERNAL_ERROR_CODE,
                    message: listFailedText(label, "list its prompts", error),
                    data: {
                      reason: "remote-failed",
                      kind: failureKind(error),
                      prefix: prefix ?? null,
                    },
                  }),
                ),
        ),
      ),
      get: (name, args) =>
        !owns(prefixes, name)
          ? Effect.succeed(undefined)
          : connected("prompts/get", (client) =>
              client.getPrompt({
                prompt: new McpSchema.Prompt({ name: remoteName(name) }),
                arguments: args,
              }),
            ).pipe(
              Effect.mapError(
                (error) =>
                  new McpSchema.InternalError({
                    message: failedText(label, `build ${name}`, error),
                  }),
              ),
            ),
      complete: (name, argument, context) =>
        !owns(prefixes, name)
          ? Effect.succeed(undefined)
          : exchanged("completion/complete", {
              ref: { type: "ref/prompt", name: remoteName(name) },
              argument,
              ...(context === undefined ? {} : { context }),
            }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(McpSchema.CompleteResult)),
              Effect.mapError(
                (error) =>
                  new McpSchema.InternalError({
                    message: failedText(label, `complete ${name}`, error),
                  }),
              ),
            ),
    });
  return Layer.unwrap(
    Effect.gen(function* () {
      const prefixes = yield* claimed;
      const catalogs = yield* McpServer.ToolCatalogs;
      return Layer.mergeAll(
        catalogOf(prefixes),
        promptsOf(prefixes),
        resourcesOf(() => catalogs.resources.length),
      );
    }),
  );
};

/** Options for {@link check}: the remote server's endpoint, and how the check signs its request. */
export interface CheckOptions {
  /** The same `url` the part proxies. */
  readonly url: string;
  /**
   * How a request is signed for `account`, the same signing the part's `http` uses: give the
   * part `http: Effect.flatMap(accounts.user.x.mine, sign)` and the check `http: sign`, so the
   * check sends exactly the request the part sends. Default: the account's own `http`.
   */
  readonly http?:
    | ((
        account: Accounts.Account,
      ) => Effect.Effect<RemoteHttp, Accounts.AccountError, HttpClient.HttpClient>)
    | undefined;
}

/**
 * A provider's `check` for an account used with a remote MCP server, as today's `mcpHealth`
 * does it: `Provider.oauth2({ name, discover: url, hosts, check: RemoteMcp.check({ url }) })`.
 *
 * **Details**
 *
 * - With the account, it initializes and reads the remote server's tools; no tool runs. A
 *   refusal fails with the kind its status maps to ({@link Provider.statusKind}), a token the
 *   account's own `http` could not renew past a refusal with `unauthorized`, and a server that
 *   cannot be reached with `unavailable`.
 * - It then does the same at the same `url` with no credential and nothing else changed. The
 *   check passes only when the server refuses that attempt (401 or 403). A server that also
 *   answers without credentials, or answers that attempt otherwise, fails with
 *   {@link Provider.Unverified}: the account could not be verified, not that it was refused.
 * - Both attempts go through the part's own client code, so its redirect rule applies.
 * - It succeeds with the server's title, or name, as the account's `displayName`.
 */
export const check =
  (options: CheckOptions): Provider.Check =>
  (account) =>
    Effect.gen(function* () {
      const { url } = options;
      const origin = new URL(url).origin;
      const where = `The MCP server at ${origin}`;
      const signed =
        options.http === undefined ? Effect.succeed(account.http) : options.http(account);
      const listed = (
        chosen: Effect.Effect<RemoteHttp, Accounts.AccountError, HttpClient.HttpClient>,
      ) =>
        remoteClient(
          url,
          `${origin}${new URL(url).pathname}`,
          "apps-account-check",
          chosen,
          Effect.succeed(undefined),
        ).connected("tools/list", (client) =>
          Effect.as(client.listTools(), client.serverInfo?.title ?? client.serverInfo?.name),
        );
      const named = yield* listed(signed).pipe(
        Effect.catch(
          (
            error,
          ): Effect.Effect<
            never,
            Provider.CheckFailure | Provider.Unverified | Accounts.AccountError
          > => {
            if (Predicate.isTagged(error, "NeedsReconnection"))
              return Provider.fail("unauthorized", `${where} refused this account.`);
            if (SameOriginHttp.isAccountError(error)) return Effect.fail(error);
            const kind = failureKind(error);
            return kind === "unavailable"
              ? Provider.fail("unavailable", `${where} could not be reached.`)
              : kind === "failed"
                ? Effect.fail(
                    new Provider.Unverified({
                      message: `${where} did not answer as an MCP server, so this account could not be checked.`,
                    }),
                  )
                : Provider.fail(kind, `${where} refused this account (${kind}).`);
          },
        ),
      );
      const unsigned = yield* listed(HttpClient.HttpClient).pipe(
        Effect.as("answered" as const),
        Effect.catch((error) => {
          const kind = failureKind(error);
          return Effect.succeed(
            kind === "unauthorized" || kind === "forbidden" || kind === "rejected"
              ? ("refused" as const)
              : ("other" as const),
          );
        }),
      );
      if (unsigned === "answered")
        return yield* new Provider.Unverified({
          message: `${where} answers without credentials, so this account cannot be verified.`,
        });
      if (unsigned === "other")
        return yield* new Provider.Unverified({
          message: `${where} did not refuse a request without credentials, so this account cannot be verified.`,
        });
      return named === undefined ? {} : { displayName: named };
    });

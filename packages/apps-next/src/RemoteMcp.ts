/**
 * Proxy another MCP server as part of the app's own MCP server, as the caller.
 * It forwards the remote server's tools, resources, resource templates, prompts,
 * completions, skills and events (see `docs/remote-proxy-parity.md`). Each request asks the remote
 * server with the HTTP client the author gives for the caller, so every member
 * sees their own tools, and a tool that appeared upstream a moment ago can be
 * called at once. Only a call carrying a revision the proxy cannot confirm needs a new listing.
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
  Pull,
  Schema,
  type SchemaIssue,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { McpClient, McpProtocol, McpSchema } from "effect/ai";
import { Base64 } from "effect/encoding";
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
import { calledRevision, changedSinceListed, definitionRevision } from "./internal/mcp-revision.ts";
import * as CatalogStore from "./internal/catalog-store.ts";
import { maxNesting, nestsWithin } from "./internal/nesting.ts";
import * as RemoteSkills from "./internal/remote-skills.ts";
import { residentContext } from "./internal/resident.ts";
import * as SameOriginHttp from "./internal/same-origin-http.ts";
import * as AccountIdentity from "./internal/account-identity.ts";
import * as SharedWork from "./internal/shared-work.ts";
import { sealedStates } from "./internal/sealed-state.ts";
import { CALL_HEADER } from "./contract.ts";
import * as Session from "./Session.ts";
import { canParseUrl } from "./internal/url.ts";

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
  /**
   * The remote server's MCP endpoint: Streamable HTTP (2026-07-28 or 2025-11-25), or the event
   * stream of an HTTP+SSE server.
   */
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
  /**
   * How long, in milliseconds, one exchange with the remote server may take, its answer read
   * whole: a listing (all its pages together), a discovery or a tool call. At most
   * {@link MAX_TIMEOUT_MS}. Default: 30 seconds for a handshake, a discovery or a listing, and
   * {@link MAX_TIMEOUT_MS} for anything else, as long as Executor lets a call run.
   */
  readonly timeoutMs?: number | undefined;
}

/** The longest `timeoutMs` a part takes: as long as Executor lets a call run. */
export const MAX_TIMEOUT_MS = 5 * 60 * 1000;

/** How long a caller's listing of the remote server's tools is answered again without asking it. */
export const LISTING_FRESH_FOR_MS = 30_000;

/** The JSON-RPC error code a listing fails with when it needs a caller or an account. */
export const CALLER_REQUIRED_CODE = -32001 as const;

const prefixPattern = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;

/** The MCP revisions a part speaks to a remote server, newest first. */
export const remoteRevisions = ["2026-07-28", "2025-11-25"] as const;

export type RemoteRevision = (typeof remoteRevisions)[number];

/**
 * How a part speaks to a remote server: one of {@link remoteRevisions} over Streamable HTTP, or
 * `"sse"`, the HTTP+SSE transport of revision 2024-11-05 that older servers still serve (a `GET`
 * that streams the address to `POST` messages to, then every answer).
 */
export type RemoteTransport = RemoteRevision | "sse";

const remoteTransports = [...remoteRevisions, "sse"] as const;

/**
 * Effect's client stops listing at 10,000 items and 16 MiB a message by default. A part lifts
 * both past the host's own caps, so the host decides what of a long list is stored and says how
 * much is left out.
 */
const remoteDiscoveryLimits = { maxItems: 50_000, maxPages: 1_000 } as const;

const remoteMaxMessageBytes = ByteSize.mebibytes(32);

/** How long one exchange with the remote server may take, by its method. */
type Deadline = (method: string) => Duration.Duration;

/**
 * The default {@link Deadline}, its body included: a listing or a discovery as long as GraphQL's
 * request, anything else (a tool call) as long as Executor lets a call run.
 */
const defaultDeadline: Deadline = (method) =>
  method === "server/discover" || method === "initialize" || method.endsWith("/list")
    ? Duration.seconds(30)
    : Duration.millis(MAX_TIMEOUT_MS);

/** Fail an exchange with the remote server that outlasts its deadline. */
const withinDeadline =
  (method: string, deadline: Deadline = defaultDeadline) =>
  <A, E, R>(exchange: Effect.Effect<A, E, R>) =>
    exchange.pipe(
      Effect.timeoutOrElse({
        duration: deadline(method),
        orElse: () =>
          Effect.fail(
            new RemoteRefused({
              message: `The remote server did not answer ${method} within ${Duration.format(deadline(method))}`,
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
  readonly recall: Effect.Effect<RemoteTransport | undefined>;
  readonly keep: (revision: RemoteTransport) => Effect.Effect<void>;
  readonly forget: Effect.Effect<void>;
}

const Remembered = Schema.fromJsonString(
  Schema.Struct({
    revision: Schema.Literals(remoteTransports),
    at: Schema.Number,
  }),
);

/** What each app's copy has read of `revisionMemory`, by key, so a call does not read it again. */
const recalledOf = new WeakMap<
  object,
  Map<string, { readonly revision: RemoteRevision; readonly at: number }>
>();

const revisionMemory = (url: string) =>
  Effect.map(KeyValueStore.KeyValueStore, (store): RevisionMemory => {
    const key = `apps/remote-mcp/revision/${url}`;
    const recalled = recalledOf.get(store) ?? new Map();
    recalledOf.set(store, recalled);
    return {
      recall: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const known = recalled.get(key);
        if (known !== undefined && now - known.at <= REVISION_LIFETIME_MS) return known.revision;
        const raw = yield* store.get(key);
        if (raw === undefined) return undefined;
        const kept = yield* Schema.decodeUnknownEffect(Remembered)(raw);
        if (now - kept.at > REVISION_LIFETIME_MS) return undefined;
        recalled.set(key, kept);
        return kept.revision;
      }).pipe(Effect.orElseSucceed(() => undefined)),
      keep: (revision) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          Effect.andThen(
            Effect.sync(() => recalled.set(key, { revision, at })),
            store.set(key, JSON.stringify({ revision, at })),
          ),
        ).pipe(Effect.ignore),
      forget: Effect.andThen(
        Effect.sync(() => recalled.delete(key)),
        store.remove(key),
      ).pipe(Effect.ignore),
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
  page: (cursor: string | undefined) => Effect.Effect<
    {
      readonly items: ReadonlyArray<unknown>;
      readonly next?: string | undefined;
    },
    E,
    R
  >,
  decode: (item: unknown) => Effect.Effect<A, Schema.SchemaError>,
  deadline: Deadline = defaultDeadline,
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
  }).pipe(withinDeadline(method, deadline));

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
  asked?: Array<string>,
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
          Effect.flatMap((parsed) => {
            if (Option.isSome(parsed) && !nestsWithin(parsed.value)) return Effect.fail(refuse());
            const request = Option.isSome(parsed) ? serverRequestOf(parsed.value) : undefined;
            if (asked !== undefined && request !== undefined && request.method !== "ping")
              asked.push(request.method);
            return Effect.void;
          }),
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

/** A request the remote server sent while answering: its id, to answer it by, and its method. */
interface ServerRequest {
  readonly id: string | number;
  readonly method: string;
}

/** The request a JSON-RPC message is, when it is one: a method and an id. */
const serverRequestOf = (message: unknown): ServerRequest | undefined =>
  Predicate.isReadonlyObject(message) &&
  typeof message["method"] === "string" &&
  (typeof message["id"] === "string" || typeof message["id"] === "number")
    ? { id: message["id"], method: message["method"] }
    : undefined;

/**
 * How an exchange answers a request the remote server sends in the middle of it, such as
 * `elicitation/create`, `sampling/createMessage` or `roots/list`. A part declares none of the
 * capabilities those need, and cannot: the caller's next request reaches the app as a new
 * request, after the remote's session may have gone with it, so a question can only cross as
 * 2026-07-28's `input_required`. A 2025-11-25 or HTTP+SSE remote is answered at once with
 * {@link unanswerable}, and a `ping` with an empty result, so neither waits out the call.
 */
type Answer = (
  request: ServerRequest,
) => Effect.Effect<void, HttpClientError.HttpClientError | RemoteRefused>;

/** What a remote server is told when it asks something a part cannot pass on. */
const unanswerable = (method: string) =>
  `Executor cannot answer ${method} in the middle of a call: it passes questions on to the person only from a server that speaks MCP 2026-07-28, which asks with input_required`;

/** What the caller is told when the remote asked something a part could not pass on. */
const askedText = (label: string, asked: ReadonlyArray<string>) =>
  `The remote MCP server under ${label} asked for ${[...new Set(asked)].join(", ")} in the middle of the call. Executor cannot pass that on from a server that speaks MCP 2025-11-25 or the HTTP+SSE transport (it can from one that speaks 2026-07-28, which asks with input_required), so the server was told it cannot be answered`;

/** The JSON-RPC answer a part sends back to a request from the remote server. */
const answerTo = (request: ServerRequest) =>
  request.method === "ping"
    ? { jsonrpc: "2.0", id: request.id, result: {} }
    : {
        jsonrpc: "2.0",
        id: request.id,
        error: {
          code: McpSchema.METHOD_NOT_FOUND_ERROR_CODE,
          message: unanswerable(request.method),
        },
      };

/** One JSON-RPC message of an exchange, read: the answer, once it is the awaited id's. */
const heardMessage = (
  method: string,
  raw: string,
  notice: Notice,
  answer: Answer,
  answerId: string,
  asked: Array<string>,
) =>
  Effect.gen(function* () {
    if (raw.trim() === "") return undefined;
    const message = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Exchanged))(raw);
    if (!nestsWithin(message)) return yield* new RemoteRefused({ message: tooDeep(method) });
    if (message.method !== undefined && message.id === undefined) {
      yield* notice({ method: message.method, params: message.params ?? {} });
      return undefined;
    }
    if (message.method !== undefined && message.id !== undefined) {
      if (message.method !== "ping") asked.push(message.method);
      yield* answer({ id: message.id, method: message.method });
      return undefined;
    }
    if (message.id !== answerId) return undefined;
    return { result: message.result, error: message.error };
  });

/**
 * The exchange's answer, read as it arrives: each message of an event stream in turn, every
 * notification before the answer handed to `notice`, every request from the remote handed to
 * `answer`, the answer to "apps-exchange" returned.
 */
const readAnswer = (
  method: string,
  answered: HttpClientResponse.HttpClientResponse,
  notice: Notice,
  answer: Answer,
  asked: Array<string>,
  answerId = "apps-exchange",
) =>
  Effect.gen(function* () {
    const found: { done: boolean; result?: unknown; error?: unknown } = {
      done: false,
    };
    const take = (raw: string) =>
      Effect.gen(function* () {
        if (found.done) return;
        const heard = yield* heardMessage(method, raw, notice, answer, answerId, asked);
        if (heard === undefined) return;
        found.done = true;
        found.result = heard.result;
        found.error = heard.error;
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

/** One server-sent event: its name (`message` when it gives none) and its data lines, joined. */
interface ServerSentEvent {
  readonly event: string;
  readonly data: string;
}

/**
 * The events of an HTTP+SSE stream, one per pull, `undefined` once the stream ends; the whole
 * stream held to one answer's size. The stream is cancelled when the scope closes.
 */
const serverSentEvents = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    const pull = yield* Stream.toPull(
      response.stream.pipe(
        Stream.mapError((error): HttpClientError.HttpClientError | RemoteRefused => error),
        Stream.limitBytes<HttpClientError.HttpClientError | RemoteRefused, never>(
          remoteAnswerBytes,
          () =>
            Stream.fail(
              new RemoteRefused({
                message: `The remote server's event stream passed ${remoteAnswerBytes} bytes`,
              }),
            ),
        ),
        Stream.decodeText(),
        Stream.splitLines,
      ),
    );
    const lines: Array<string> = [];
    const state = { ended: false };
    const nextLine = Effect.gen(function* () {
      while (lines.length === 0) {
        if (state.ended) return undefined;
        const chunk = yield* pull.pipe(Pull.catchDone(() => Effect.succeed(undefined)));
        if (chunk === undefined) state.ended = true;
        else lines.push(...chunk);
      }
      return lines.shift();
    });
    return Effect.gen(function* () {
      let event = "message";
      const data: Array<string> = [];
      while (true) {
        const line = yield* nextLine;
        if (line === undefined)
          return data.length === 0 ? undefined : ({ event, data: data.join("\n") } as const);
        if (line === "") {
          if (data.length > 0) return { event, data: data.join("\n") } as ServerSentEvent;
          event = "message";
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /u, "");
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
    }) as Effect.Effect<
      ServerSentEvent | undefined,
      HttpClientError.HttpClientError | RemoteRefused
    >;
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

/**
 * What the remote server said when it refused, when it said anything: a JSON-RPC error as its
 * message and code, from Effect's client or from our own exchange, never the transport's text.
 */
const remoteAnswer = (error: unknown): string | undefined => {
  const answered = answeredError(error);
  if (answered !== undefined) return `${answered.message} (code ${answered.code})`;
  return Predicate.isTagged(error, "McpClientError") &&
    Predicate.hasProperty(error, "reason") &&
    Predicate.isTagged(error.reason, "ProtocolError") &&
    Predicate.hasProperty(error.reason, "message") &&
    typeof error.reason.message === "string"
    ? error.reason.message
    : Predicate.isTagged(error, "RemoteRefused") && Predicate.hasProperty(error, "message")
      ? String(error.message)
      : undefined;
};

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
type CallerCapabilities = {
  readonly extensions?: Readonly<Record<string, unknown>>;
};

/** MCP 2026-07-28 encodes values that HTTP would reject, trim or mistake for Base64. */
const headerValue = (value: string) =>
  /^[\x20-\x7e]*$/u.test(value) &&
  value.trim() === value &&
  !(value.startsWith("=?base64?") && value.endsWith("?="))
    ? value
    : `=?base64?${Base64.encode(value)}?=`;

const schemaMaps = new Set([
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies",
]);
const schemaLists = new Set(["allOf", "anyOf", "oneOf", "prefixItems", "items"]);
const schemaChildren = new Set([
  "additionalProperties",
  "unevaluatedProperties",
  "propertyNames",
  "items",
  "additionalItems",
  "unevaluatedItems",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "contentSchema",
]);

/** Only a listed tool can declare routing parameters, along chains of JSON Schema properties. */
const routingHeaders = (method: string, params: Readonly<Record<string, unknown>>, tool: unknown) =>
  Effect.gen(function* () {
    const headers: Record<string, string> = { "mcp-method": method };
    const named = method === "resources/read" ? params.uri : params.name;
    if (
      typeof named === "string" &&
      (method === "tools/call" || method === "prompts/get" || method === "resources/read")
    )
      headers["mcp-name"] = headerValue(named);
    if (method !== "tools/call" || !Predicate.isReadonlyObject(tool)) return headers;
    const names = new Set<string>();
    const pending: Array<{
      schema: unknown;
      value?: unknown;
      position: "root" | "property" | "other";
    }> = [{ schema: tool.inputSchema, value: params.arguments, position: "root" }];
    for (const { schema, value, position } of pending) {
      if (!Predicate.isReadonlyObject(schema)) continue;
      const name = schema["x-mcp-header"];
      if (name !== undefined) {
        if (
          position !== "property" ||
          typeof name !== "string" ||
          !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(name) ||
          names.has(name.toLowerCase()) ||
          (schema.type !== "string" && schema.type !== "integer" && schema.type !== "boolean")
        )
          return yield* new RemoteRefused({ message: "Invalid x-mcp-header annotation" });
        names.add(name.toLowerCase());
        if (value !== undefined && value !== null) {
          if (
            schema.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== schema.type
          )
            return yield* new RemoteRefused({ message: "Invalid MCP header parameter" });
          headers[`mcp-param-${name.toLowerCase()}`] = headerValue(String(value));
        }
      }
      for (const [keyword, child] of Object.entries(schema)) {
        if (keyword === "properties" && Predicate.isReadonlyObject(child)) {
          for (const [key, field] of Object.entries(child)) {
            pending.push({
              schema: field,
              value:
                Predicate.isReadonlyObject(value) && Object.hasOwn(value, key)
                  ? value[key]
                  : undefined,
              position: position === "other" ? "other" : "property",
            });
          }
        } else if (schemaMaps.has(keyword) && Predicate.isReadonlyObject(child)) {
          for (const field of Object.values(child))
            pending.push({ schema: field, position: "other" });
        } else if (schemaLists.has(keyword) && Array.isArray(child)) {
          for (const field of child) pending.push({ schema: field, position: "other" });
        } else if (schemaChildren.has(keyword)) pending.push({ schema: child, position: "other" });
      }
    }
    return headers;
  });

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

const decodeCallSession = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      callerSession: Schema.optional(Schema.String),
      invocation: Schema.optional(Schema.String),
    }),
  ),
);

const states = sealedStates("apps/remote-mcp/state-key");

/** What the stored pieces of a caller's listed tools are; a revision names it with its content. */
const LISTED_LAYOUT = "tools with revisions in buckets, 1";

/** One entry of a stored listing: its tool as it was listed, and the revision of its definition. */
type ListedEntry = {
  readonly tool: unknown;
  readonly revision: string;
};

const decodeListedBucket = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Struct({ tool: Schema.Unknown, revision: Schema.String })),
);

interface ListingAnswer {
  readonly value: ReadonlyArray<{
    readonly tool: McpSchema.Tool;
    readonly revision: string | undefined;
  }>;
  readonly accounts: ReadonlyArray<string>;
}

const keptListings = 64;

/** Keep a caller's listing, the most recent of at most {@link keptListings}. */
const keepListing = (
  kept: Map<string, { readonly at: number; readonly answer: ListingAnswer }>,
  key: string,
  entry: { readonly at: number; readonly answer: ListingAnswer },
) => {
  kept.delete(key);
  kept.set(key, entry);
  for (const oldest of kept.keys()) {
    if (kept.size <= keptListings) break;
    kept.delete(oldest);
  }
};

/**
 * What each app's copy keeps in memory for its parts, by its `KeyValueStore`: the listings that
 * run and those answered lately, and the 2025-11-25 sessions open with remote servers. Every key
 * names the part's url and prefix and the caller's view, so two callers or two parts never share.
 */
interface PartsState {
  readonly listings: {
    readonly listing: SharedWork.SharedWork;
    readonly kept: Map<string, { readonly at: number; readonly answer: ListingAnswer }>;
  };
  readonly sessions: Pick<Sessions, "opened" | "opening">;
}

const statesOf = new WeakMap<object, PartsState>();

const stateOf = (store: object): PartsState => {
  const found = statesOf.get(store);
  if (found !== undefined) return found;
  const made: PartsState = {
    listings: { listing: SharedWork.make(), kept: new Map() },
    sessions: {
      opened: new Map<string, string | undefined>(),
      opening: SharedWork.make(),
    },
  };
  statesOf.set(store, made);
  return made;
};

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
const PromptPage = Schema.Struct({
  prompts: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String),
});

const EventsPage = Schema.Struct({
  events: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String),
});

const RemoteEvent = Schema.Struct({
  name: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  delivery: Schema.Array(Schema.String),
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
  payloadSchema: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  _meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const RemoteGrant = Schema.Struct({
  id: Schema.String,
  refreshBefore: Schema.NullOr(Schema.String),
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  truncated: Schema.optional(Schema.Boolean),
});

const RemoteRpcError = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.Number,
    message: Schema.String,
    data: Schema.optional(Schema.Unknown),
  }),
);

/** The JSON-RPC error a remote server answered, when it answered one. */
const answeredError = (error: unknown) =>
  Predicate.isTagged(error, "RemoteRefused") && Predicate.hasProperty(error, "message")
    ? Option.getOrUndefined(Schema.decodeUnknownOption(RemoteRpcError)(String(error.message)))
    : undefined;

const ListedPage = Schema.Struct({
  tools: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String),
});

/**
 * The 2025-11-25 sessions a part keeps open with its remote server, by caller and credential, so a
 * call sends one request rather than opening and ending a session around it. Only the session's id
 * is kept; every request still goes with the caller's own client.
 */
interface Sessions {
  /**
   * The key of the session a request sent with `client` may go on: the caller, the credential
   * `client` sends and the capabilities declared. `undefined` when the request keeps no session.
   */
  readonly key: (
    capabilities: CallerCapabilities,
    client: HttpClient.HttpClient,
  ) => Effect.Effect<string | undefined>;
  readonly opened: Map<string, string | undefined>;
  readonly opening: SharedWork.SharedWork;
}

const keptSessions = 64;

/** Keep `session` for `key`, the most recent of at most {@link keptSessions}. */
const keepSession = (
  opened: Map<string, string | undefined>,
  key: string,
  session: string | undefined,
) => {
  opened.delete(key);
  opened.set(key, session);
  for (const oldest of opened.keys()) {
    if (opened.size <= keptSessions) break;
    opened.delete(oldest);
  }
};
/** What a remote server said about itself when a session opened. */
interface Opened {
  readonly instructions?: string | undefined;
  readonly serverInfo?:
    | {
        readonly name?: string | undefined;
        readonly title?: string | undefined;
        readonly icons?: ReadonlyArray<unknown> | undefined;
      }
    | undefined;
}

const OpenedAnswer = Schema.Struct({
  instructions: Schema.optional(Schema.String),
  serverInfo: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
      icons: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
});

/** The parts of an `initialize` answer a part keeps; nothing when it does not read as one. */
const openedOf = (answer: unknown): Opened =>
  Option.getOrElse(Schema.decodeUnknownOption(OpenedAnswer)(answer), () => ({}));

/** What a request already brought from the remote: the methods it asked that a part cannot answer. */
type Asked = Array<string>;

/** Whether a failed 2025-11-25 handshake says the server has no Streamable HTTP endpoint: a 404 or 405, as today's format falls back on. */
const servesNoStreamableHttp = (error: unknown) =>
  Predicate.isTagged(error, "McpClientError") &&
  Predicate.hasProperty(error, "reason") &&
  Predicate.isTagged(error.reason, "HttpError") &&
  Predicate.hasProperty(error.reason, "status") &&
  [404, 405].includes(Number(error.reason.status));

/** Whether a remembered HTTP+SSE server refused its stream in a way that says it changed transport. */
const sseRefused = (error: unknown) =>
  HttpClientError.isHttpClientError(error) &&
  error.response !== undefined &&
  [400, 404, 405, 406, 415].includes(error.response.status);

const remoteClient = <R>(
  url: string,
  label: string,
  clientName: string,
  chosen: Effect.Effect<RemoteHttp, Session.NoSession | Accounts.AccountError, R>,
  memory: Effect.Effect<RevisionMemory | undefined, never, R>,
  deadline: Deadline = defaultDeadline,
  sessions: Effect.Effect<Sessions | undefined, never, R> = Effect.succeed(undefined),
) => {
  const origin = new URL(url).origin;
  const requested = Effect.flatMap(chosen, (author) =>
    Effect.tap(SameOriginHttp.sameOrigin(author, origin, label, "RemoteMcp.proxy"), ({ http }) =>
      Effect.map(Effect.serviceOption(HttpClient.HttpClient), (own) => {
        const fingerprint =
          Option.isSome(own) && own.value === author
            ? Effect.succeed("no account")
            : AccountIdentity.fingerprintOf(author);
        if (fingerprint !== undefined) AccountIdentity.signsWith(http, fingerprint);
      }),
    ),
  );
  const handshake = (revision: RemoteRevision, http: HttpClient.HttpClient, skills: boolean) =>
    Layer.build(
      McpClient.layerHttp({
        name: clientName,
        version: "1.0.0",
        url,
        protocol: adapterOf(revision),
        discoveryLimits: remoteDiscoveryLimits,
        maxMessageBytes: remoteMaxMessageBytes,
        ...(skills ? { extensions: { skills: true } } : {}),
      }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http))),
    );
  const legacyExchange = (
    given: HttpClient.HttpClient,
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    notice: Notice,
    asked: Asked,
    kept: Sessions | undefined,
    opened?: (answer: unknown) => Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      const http = HttpClient.filterStatusOk(given);
      const post = (message: object, session: string | undefined) =>
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            ...(session === undefined
              ? {}
              : {
                  "mcp-session-id": session,
                  "mcp-protocol-version": "2025-11-25",
                }),
          }),
          HttpClientRequest.bodyText(
            JSON.stringify({ jsonrpc: "2.0", ...message }),
            "application/json",
          ),
        );
      const answerOn =
        (session: string | undefined): Answer =>
        (request) =>
          http.execute(post(answerTo(request), session)).pipe(Effect.asVoid);
      const open = Effect.gen(function* () {
        const answered = yield* http.execute(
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
        const session = answered.headers["mcp-session-id"];
        const initialized = yield* readAnswer(
          "initialize",
          answered,
          ignoreNotices,
          answerOn(session),
          asked,
          "apps-open",
        );
        if (opened !== undefined) yield* opened(initialized);
        yield* http.execute(post({ method: "notifications/initialized" }, session));
        return session;
      }).pipe(withinDeadline("initialize", deadline));
      const sharedSessionId = `apps-exchange-${crypto.randomUUID()}`;
      const key = kept === undefined ? undefined : yield* kept.key(capabilities, given);
      const id = key === undefined ? "apps-exchange" : sharedSessionId;
      const cancelled = (session: string | undefined) =>
        http
          .execute(
            post(
              {
                method: "notifications/cancelled",
                params: { requestId: id, reason: "The caller stopped waiting" },
              },
              session,
            ),
          )
          .pipe(Effect.timeout(sessionCloseDeadline), Effect.ignore);
      const exchange = (session: string | undefined) =>
        Effect.flatMap(http.execute(post({ id, method, params }, session)), (answered) =>
          readAnswer(method, answered, notice, answerOn(session), asked, id),
        );
      if (kept === undefined || key === undefined) {
        const session = yield* open;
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
        return yield* exchange(session).pipe(Effect.ensuring(close));
      }
      const fresh = kept.opening.run(
        key,
        Effect.tap(open, (session) => Effect.sync(() => keepSession(kept.opened, key, session))),
      );
      const reused = kept.opened.has(key);
      const session = reused ? kept.opened.get(key) : yield* fresh;
      const forget = Effect.sync(() => {
        if (kept.opened.get(key) === session) kept.opened.delete(key);
      });
      const sent = (session: string | undefined) =>
        exchange(session).pipe(Effect.onInterrupt(() => cancelled(session)));
      return yield* sent(session).pipe(
        Effect.catchIf(
          (error) =>
            reused &&
            Predicate.isTagged(error, "HttpClientError") &&
            Predicate.hasProperty(error, "response") &&
            Predicate.hasProperty(error.response, "status") &&
            error.response.status === 404,
          () => Effect.andThen(forget, Effect.flatMap(fresh, sent)),
        ),
        Effect.tapError((error) =>
          Predicate.isTagged(error, "HttpClientError") ? forget : Effect.void,
        ),
      );
    });
  const modernExchange = (
    given: HttpClient.HttpClient,
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    notice: Notice,
    asked: Asked,
    tool: unknown,
  ) =>
    Effect.gen(function* () {
      const headers = yield* routingHeaders(method, params, tool);
      const answered = yield* HttpClient.filterStatusOk(given).execute(
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            ...headers,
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
      );
      return yield* readAnswer(
        method,
        answered,
        notice,
        (request) =>
          Effect.fail(
            new RemoteRefused({
              message: `The remote server sent ${request.method} in the middle of ${method}, which MCP 2026-07-28 does not allow: it asks with input_required`,
            }),
          ),
        asked,
      );
    });
  /**
   * One session over the HTTP+SSE transport of 2024-11-05: a `GET` whose event stream names the
   * address to post to (on `url`'s origin only), `initialize`, then `method` when one is given,
   * every answer read from that stream; the stream is closed with the exchange. Without a method
   * it answers the handshake's own result.
   */
  const sseExchange = (
    given: HttpClient.HttpClient,
    method: string | undefined,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    notice: Notice,
    asked: Asked,
    opened?: (answer: unknown) => Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      const http = HttpClient.filterStatusOk(given);
      const stream = yield* http.execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.setHeaders({ accept: "text/event-stream" }),
        ),
      );
      const next = yield* serverSentEvents(stream);
      const named = yield* Effect.gen(function* () {
        while (true) {
          const event = yield* next;
          if (event === undefined)
            return yield* new RemoteRefused({
              message: "The remote server's event stream ended before it named where to post",
            });
          if (event.event === "endpoint") return event.data.trim();
        }
      });
      if (!canParseUrl(named, url))
        return yield* new RemoteRefused({
          message: "The remote server's event stream named an address that is not a URL",
        });
      const target = new URL(named, url);
      if (target.origin !== origin)
        return yield* new RemoteRefused({
          message: `The remote server's event stream named an address on another origin, ${target.origin}, which is not used`,
        });
      const post = (message: object) =>
        http
          .execute(
            HttpClientRequest.post(target.toString()).pipe(
              HttpClientRequest.bodyText(
                JSON.stringify({ jsonrpc: "2.0", ...message }),
                "application/json",
              ),
            ),
          )
          .pipe(Effect.asVoid);
      const answer: Answer = (request) => post(answerTo(request));
      const answerOf = (about: string, answerId: string, heard: Notice) =>
        Effect.gen(function* () {
          while (true) {
            const event = yield* next;
            if (event === undefined)
              return yield* new RemoteRefused({
                message: `No answer to ${about}`,
              });
            if (event.event !== "message") continue;
            const found = yield* heardMessage(about, event.data, heard, answer, answerId, asked);
            if (found === undefined) continue;
            if (found.error !== undefined)
              return yield* new RemoteRefused({
                message: JSON.stringify(found.error),
              });
            return found.result;
          }
        });
      const open = yield* Effect.andThen(
        post({
          id: "apps-open",
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities,
            clientInfo: { name: clientName, version: "1.0.0" },
          },
        }),
        answerOf("initialize", "apps-open", ignoreNotices),
      ).pipe(withinDeadline("initialize", deadline));
      if (opened !== undefined) yield* opened(open);
      yield* post({ method: "notifications/initialized" });
      if (method === undefined) return open;
      yield* post({ id: "apps-exchange", method, params });
      return yield* answerOf(method, "apps-exchange", notice);
    }).pipe(Effect.scoped);
  const exchangeAt = (
    http: HttpClient.HttpClient,
    revision: RemoteTransport,
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities,
    notice: Notice,
    asked: Asked = [],
    opened?: (answer: unknown) => Effect.Effect<void>,
    tool?: unknown,
  ) =>
    (revision === "2026-07-28"
      ? modernExchange(http, method, params, capabilities, notice, asked, tool)
      : revision === "2025-11-25"
        ? Effect.flatMap(sessions, (kept) =>
            legacyExchange(http, method, params, capabilities, notice, asked, kept, opened),
          )
        : sseExchange(http, method, params, capabilities, notice, asked, opened)
    ).pipe(withinDeadline(method, deadline));
  const negotiated = (
    http: HttpClient.HttpClient,
    remembered: RevisionMemory | undefined,
    skills: boolean,
  ) =>
    Effect.gen(function* () {
      const known = remembered === undefined ? undefined : yield* remembered.recall;
      const sse = {
        client: undefined,
        revision: "sse" as RemoteTransport,
      } as const;
      if (known === "sse") {
        const opened = yield* Effect.exit(
          sseExchange(http, undefined, {}, {}, ignoreNotices, []).pipe(
            withinDeadline("initialize", deadline),
          ),
        );
        if (Exit.isSuccess(opened)) return sse;
        if (!Cause.hasFails(opened.cause) || !sseRefused(Cause.squash(opened.cause)))
          return yield* Effect.failCause(opened.cause);
        if (remembered !== undefined) yield* remembered.forget;
      } else if (known !== undefined) {
        const opened = yield* Effect.exit(handshake(known, http, skills));
        if (Exit.isSuccess(opened))
          return { client: opened.value, revision: known as RemoteTransport };
        if (!Cause.hasFails(opened.cause) || !mismatched(Cause.squash(opened.cause)))
          return yield* Effect.failCause(opened.cause);
        if (remembered !== undefined) yield* remembered.forget;
      }
      const [newest, older] = remoteRevisions;
      const modern = yield* Effect.exit(handshake(newest, http, skills));
      if (Exit.isSuccess(modern)) {
        if (remembered !== undefined) yield* remembered.keep(newest);
        return { client: modern.value, revision: newest as RemoteTransport };
      }
      if (!Cause.hasFails(modern.cause) || !mismatched(Cause.squash(modern.cause)))
        return yield* Effect.failCause(modern.cause);
      const legacy = yield* Effect.exit(handshake(older, http, skills));
      if (Exit.isSuccess(legacy)) {
        if (remembered !== undefined) yield* remembered.keep(older);
        return { client: legacy.value, revision: older as RemoteTransport };
      }
      if (!Cause.hasFails(legacy.cause) || !servesNoStreamableHttp(Cause.squash(legacy.cause)))
        return yield* Effect.failCause(legacy.cause);
      const opened = yield* Effect.exit(
        sseExchange(http, undefined, {}, {}, ignoreNotices, []).pipe(
          withinDeadline("initialize", deadline),
        ),
      );
      if (Exit.isFailure(opened)) return yield* Effect.failCause(legacy.cause);
      if (remembered !== undefined) yield* remembered.keep("sse");
      return sse;
    });
  /**
   * The one way to agree a revision with the remote: through the depth check and within the
   * handshake's deadline, with a refusal of the check reported as the exchange's own.
   */
  const negotiate = (
    http: HttpClient.HttpClient,
    remembered: RevisionMemory | undefined,
    refused: { message?: string | undefined } = {},
    asked?: Asked,
    skills = false,
  ) =>
    negotiated(boundedNesting(http, refused, asked), remembered, skills).pipe(
      withinDeadline("initialize", deadline),
      Effect.mapError((error) =>
        refused.message === undefined ? error : new RemoteRefused({ message: refused.message }),
      ),
    );
  /** An exchange over the HTTP+SSE transport, for work Effect's client cannot do there. */
  const overSse =
    (http: HttpClient.HttpClient, asked: Asked) =>
    (
      method: string,
      params: Readonly<Record<string, unknown>>,
      opened?: (answer: unknown) => Effect.Effect<void>,
    ) =>
      sseExchange(http, method, params, {}, ignoreNotices, asked, opened).pipe(
        withinDeadline(method, deadline),
      );
  /**
   * `work` with Effect's client for the revision the remote speaks, or `sse` with an exchange
   * when it speaks only the HTTP+SSE transport, which Effect's client does not. `skills` has the
   * client declare the Skills extension, which only the skill methods need: every other request
   * declares nothing the caller did not.
   */
  const connected = <A, E, E2>(
    method: string,
    work: (client: McpClient.McpClient) => Effect.Effect<A, E>,
    sse: (exchange: ReturnType<typeof overSse>) => Effect.Effect<A, E2>,
    asked: Asked = [],
    connectOptions: { readonly skills?: boolean } = {},
  ) =>
    Effect.gen(function* () {
      const { http, surfaced } = yield* requested;
      const remembered = yield* memory;
      const refused: { message?: string | undefined } = {};
      return yield* Effect.gen(function* () {
        const { client } = yield* negotiate(
          http,
          remembered,
          refused,
          asked,
          connectOptions.skills === true,
        );
        if (client === undefined)
          return yield* sse(overSse(http, asked)).pipe(withinDeadline(method, deadline));
        return yield* Effect.flatMap(McpClient.McpClient, work).pipe(
          Effect.provideContext(client),
          withinDeadline(method, deadline),
        );
      }).pipe(
        Effect.mapError((error) =>
          refused.message === undefined ? error : new RemoteRefused({ message: refused.message }),
        ),
        scopedWithCloseDeadline,
        surfaced,
      );
    });
  const unsupportedVersion = (error: unknown) => answeredError(error)?.code === -32022;
  /**
   * The revision to speak, agreed afresh: once for every request on the same session key that asks
   * while it runs, when the part keeps sessions.
   */
  const agreed = (http: HttpClient.HttpClient, remembered: RevisionMemory | undefined) =>
    Effect.flatMap(sessions, (kept) => {
      const agreeing = Effect.map(
        scopedWithCloseDeadline(negotiate(http, remembered)),
        (negotiation) => negotiation.revision,
      );
      return kept === undefined
        ? agreeing
        : Effect.flatMap(kept.key({}, http), (key) =>
            key === undefined ? agreeing : kept.opening.run(`revision ${key}`, agreeing),
          );
    });
  const exchanged = (
    method: string,
    params: Readonly<Record<string, unknown>>,
    capabilities: CallerCapabilities = {},
    notice: Notice = ignoreNotices,
    asked: Asked = [],
    opened?: (answer: unknown) => Effect.Effect<void>,
    tool?: unknown,
  ) =>
    Effect.flatMap(requested, ({ http, surfaced }) =>
      surfaced(
        Effect.gen(function* () {
          const remembered = yield* memory;
          const known = remembered === undefined ? undefined : yield* remembered.recall;
          const revisionNow = known ?? (yield* agreed(http, remembered));
          const send = (revision: RemoteTransport) =>
            exchangeAt(http, revision, method, params, capabilities, notice, asked, opened, tool);
          return yield* send(revisionNow).pipe(
            Effect.catchIf(unsupportedVersion, (error) =>
              Effect.gen(function* () {
                if (remembered !== undefined) yield* remembered.forget;
                if (
                  method === "tools/call" ||
                  method === "events/subscribe" ||
                  method === "events/unsubscribe"
                )
                  return yield* Effect.fail(error);
                return yield* send(yield* agreed(http, remembered));
              }),
            ),
          );
        }),
      ),
    );
  /** The revision the remote speaks: as remembered, or agreed afresh. */
  const spoken = Effect.flatMap(requested, ({ http, surfaced }) =>
    surfaced(
      Effect.gen(function* () {
        const remembered = yield* memory;
        const known = remembered === undefined ? undefined : yield* remembered.recall;
        return known ?? (yield* agreed(http, remembered));
      }),
    ),
  );
  return { connected, exchanged, spoken };
};

/**
 * How many of a remote's skills are read at once when listing them. Together they still send at
 * most `RemoteSkills.FILES_AT_ONCE` reads at a time, as one skill alone does.
 */
const SKILLS_AT_ONCE = 4;

/**
 * A part of the app's MCP server that proxies a remote MCP server, read on each
 * request as the caller. It forwards tools, resources, prompts and completions.
 *
 * **Details**
 *
 * - `tools/list` lists the remote server's tools under `prefix`. With no caller
 *   (a member's account and nobody signed in), the listing fails with code
 *   {@link CALLER_REQUIRED_CODE} and `data.reason` `"caller-required"`, which
 *   tells Executor the app's tools differ per member. A caller who has not
 *   linked the account, or whose account needs reconnecting, sees none of this
 *   part's tools, and the other parts still list.
 * - `tools/call` forwards a name under `prefix` directly. If Executor supplies a
 *   revision the caller's listing cannot confirm, the proxy refreshes that
 *   listing once and requires an exact match before calling. With no linked
 *   account it answers an error result whose
 *   `structuredContent` is `{ _tag: "NotLinked" | "NeedsReconnection",
 *   account, owner, url }`, `url` being the page to link or reconnect the
 *   account when Executor gives one.
 * - On MCP 2026-07-28, tool calls, prompt gets and resource reads send the
 *   remote name or URI in `Mcp-Name`. A listed tool's `x-mcp-header` properties
 *   mirror the arguments sent upstream in `Mcp-Param-*` headers.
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
 *   or nothing for a part without a prefix). For an open server (no `http`)
 *   they are kept once for everyone, nobody signed in included. Otherwise a
 *   caller who has not linked the account, or nobody signed in, gets none of
 *   them; a remote with no instructions adds nothing. Each part adds at most
 *   `McpServer.PART_INSTRUCTIONS_LIMIT` characters, and says what was left out.
 * - Listing: listings by the same caller (the member, or anyone for an open
 *   server) that arrive while one runs share it, and one that stops waiting
 *   does not fail the others. Its answer is given again for
 *   {@link LISTING_FRESH_FOR_MS}, each member's apart. The tools a caller was
 *   last listed are kept in the app's `KeyValueStore`, once per content, so
 *   Executor's own listing gets summaries and `executor/describe` answers a
 *   tool's whole record from what was listed.
 * - Sessions: a 2025-11-25 remote's session is kept open while the app's copy
 *   runs, per client session (the gateway's `callerSession`, with the member)
 *   and per credential, so state the remote keeps per session stays with the
 *   client session and the account that set it. The gateway names a client that
 *   gives no session of its own by its member and connection. A request from
 *   outside the gateway, or whose `http` is a client the author composed,
 *   keeps a session only for its own call. A session the remote answers 404 is opened again and
 *   the call sent once more, and a call the caller stops waiting for is
 *   cancelled with `notifications/cancelled`.
 * - Deadlines: `timeoutMs` bounds every exchange with the remote server;
 *   without it a handshake, discovery or listing may take 30 seconds, and
 *   anything else {@link MAX_TIMEOUT_MS}.
 * - Revisions: the part asks a remote server for 2026-07-28 first and falls
 *   back to 2025-11-25, and remembers which it speaks by its address in the
 *   app's `KeyValueStore` for {@link REVISION_LIFETIME_MS}. A handshake that
 *   fails as a mismatch (see `mismatched`: Effect refusing the answered version,
 *   a JSON-RPC -32022 or -32601, or an HTTP 400, 404, 405, 406 or 415) forgets
 *   it and asks again, once; nothing that already reached a tool is sent again.
 *   A remote whose 2025-11-25 handshake fails with a 404 or 405 is then spoken
 *   to over the HTTP+SSE transport of 2024-11-05 (its event stream at `url`,
 *   messages posted to the address it names on `url`'s origin), remembered the
 *   same way, for every kind the part forwards.
 * - Requests from the remote mid-call (`elicitation/create`,
 *   `sampling/createMessage`, `roots/list`): a part declares none of them and
 *   answers each at once that it cannot be answered there; only a 2026-07-28
 *   remote's `input_required` reaches the caller. When the call then fails, the
 *   caller's error says why first.
 * - Skills: the remote's skills (the MCP Skills extension) are served by the
 *   app's server, every file checked against the remote's digest. Under a
 *   prefix each is renamed into the part's namespace, the prefix in the Agent
 *   Skills name alphabet: `refunds` under `Acme_Billing` is
 *   `acme-billing-refunds`, its directory and its `SKILL.md` frontmatter `name`
 *   with it, so two parts that serve one skill name stay apart.
 * - Events: a 2026-07-28 remote's webhook events are listed under `prefix`,
 *   and `events/subscribe` and `events/unsubscribe` reach it under its own
 *   names with the delivery the subscriber (Executor) gives.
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
  if (
    options.timeoutMs !== undefined &&
    (!Number.isInteger(options.timeoutMs) ||
      options.timeoutMs <= 0 ||
      options.timeoutMs > MAX_TIMEOUT_MS)
  )
    throw new Error(
      `RemoteMcp.proxy: the timeoutMs of "${prefix ?? url}" must be a whole number of milliseconds from 1 to ${MAX_TIMEOUT_MS}`,
    );
  const deadline: Deadline =
    options.timeoutMs === undefined
      ? defaultDeadline
      : (
          (timeout) => () =>
            timeout
        )(Duration.millis(options.timeoutMs));
  const label =
    prefix === undefined ? `${new URL(url).origin}${new URL(url).pathname}` : `"${prefix}"`;
  /**
   * Whose view of the remote server a request gets: the signed-in member's when `http` gives
   * the caller's client, and the app's own (`app`) for an open server or with nobody signed in.
   */
  const callerScope: Effect.Effect<string> =
    options.http === undefined
      ? Effect.succeed("app")
      : Effect.map(Effect.option(Session.current), (session) =>
          Option.isSome(session) ? `user:${session.value.user.id}` : "app",
        );
  /**
   * What a kept session belongs to: the client session a call comes from (the gateway's
   * `callerSession`) with the member, and the credential `client` sends. When there is no client
   * session, as for background work, or the author composed `client`, it belongs to this one
   * call instead.
   */
  const sessionKey = (capabilities: CallerCapabilities, client: HttpClient.HttpClient) =>
    Effect.gen(function* () {
      const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
      const call = Option.flatMap(request, (found) =>
        decodeCallSession(found.headers[CALL_HEADER] ?? ""),
      );
      const { callerSession, invocation } = Option.getOrElse(call, () => ({
        callerSession: undefined,
        invocation: undefined,
      }));
      const signed = AccountIdentity.fingerprintOf(client);
      const credential =
        signed === undefined ? undefined : Option.getOrUndefined(yield* Effect.option(signed));
      const session = yield* Effect.option(Session.current);
      const member = Option.isSome(session) ? session.value.user.id : null;
      const owner =
        callerSession !== undefined && credential !== undefined
          ? ["session", member, callerSession, credential]
          : invocation === undefined
            ? undefined
            : ["call", member, invocation, credential ?? null];
      return owner === undefined
        ? undefined
        : JSON.stringify([url, prefix ?? null, owner, capabilities]);
    });
  const { connected, exchanged, spoken } = remoteClient<
    R | HttpClient.HttpClient | KeyValueStore.KeyValueStore
  >(
    url,
    label,
    `apps-remote-${prefix ?? "unprefixed"}`,
    options.http ??
      (HttpClient.HttpClient as Effect.Effect<RemoteHttp, never, HttpClient.HttpClient>),
    revisionMemory(url),
    deadline,
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const own = yield* HttpClient.HttpClient;
      return {
        key: (capabilities: CallerCapabilities, client: HttpClient.HttpClient) =>
          Effect.provideService(sessionKey(capabilities, client), HttpClient.HttpClient, own),
        ...stateOf(store).sessions,
      };
    }),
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
  const part = `${encodeURIComponent(url)}/${encodeURIComponent(prefix ?? "")}`;
  /** The tools the caller was last listed, with their revisions, kept for describe and calls. */
  const listedStore = (scope: string) =>
    CatalogStore.makeShared(
      `apps/remote-mcp/tools/${part}/${encodeURIComponent(scope)}`,
      `apps/remote-mcp/tools/${part}/content`,
    );
  /**
   * Executor can refresh an app account without a caller. An authored HTTP client may still
   * depend on the member, so that refresh invalidates a member's view but never supplies it.
   */
  const appPointer = Effect.flatMap(listedStore("app"), (store) => store.pointer);
  const listingView = Effect.gen(function* () {
    const scope = yield* callerScope;
    const capabilities = yield* callerCapabilities;
    const shared = scope === "app" ? undefined : (yield* appPointer)?.revision;
    const key = JSON.stringify([url, prefix ?? null, scope, capabilities, shared]);
    return { scope, capabilities, shared, key };
  });
  type ListingView = Effect.Success<typeof listingView>;
  const keepListed = (tools: ReadonlyArray<McpSchema.Tool>, { scope, shared }: ListingView) =>
    Effect.gen(function* () {
      const entries = yield* Effect.forEach(tools, (tool) =>
        Effect.gen(function* () {
          const revision = yield* definitionRevision(tool);
          return [tool.name, { tool, revision }] as const;
        }),
      );
      const store = yield* listedStore(scope);
      const revision = yield* CatalogStore.revisionOf(JSON.stringify([LISTED_LAYOUT, entries]));
      const pointer = yield* store.pointer;
      if (pointer?.revision === revision && pointer.meta === shared) yield* store.touch(pointer);
      else yield* store.publish(revision, { tool: CatalogStore.bucketize(entries) }, shared);
      return new Map(entries.map(([name, entry]) => [name, entry.revision]));
    });
  /**
   * The entry the caller's stored listing keeps for `remote`, its tool still undecoded so a
   * revision check never validates a whole schema; `listed` says whether a listing is stored.
   */
  const keptEntry = (remote: string, { scope, shared }: ListingView) =>
    Effect.gen(function* () {
      const store = yield* listedStore(scope);
      const pointer = yield* store.pointer;
      if (pointer === undefined || pointer.meta !== shared)
        return { listed: false, entry: Option.none<ListedEntry>() } as const;
      const buckets = pointer.pieces["tool"] ?? 0;
      if (buckets === 0) return { listed: true, entry: Option.none<ListedEntry>() } as const;
      const bucket = yield* store.piece(
        pointer.revision,
        "tool",
        CatalogStore.bucketOf(remote, buckets),
      );
      return {
        listed: true,
        entry: Option.flatMap(decodeListedBucket(bucket), (entries) =>
          Option.fromNullishOr(entries[remote]),
        ),
      } as const;
    });
  /** The tool the caller was last listed under its remote name, with its revision. */
  const keptListed = (remote: string) =>
    Effect.gen(function* () {
      const kept = yield* keptEntry(remote, yield* listingView);
      if (Option.isNone(kept.entry)) return { listed: kept.listed, found: undefined } as const;
      const tool = yield* Schema.decodeUnknownEffect(McpSchema.Tool)(kept.entry.value.tool);
      return {
        listed: kept.listed,
        found: { tool, revision: kept.entry.value.revision },
      } as const;
    });
  /**
   * Use the same definition for the revision check and routing headers. Once the in-memory
   * answer expires, another copy of the app may have stored a newer listing for this caller.
   */
  const listedForCall = (remote: string) =>
    Effect.gen(function* () {
      const view = yield* listingView;
      const { listings } = stateOf(yield* KeyValueStore.KeyValueStore);
      const now = yield* Clock.currentTimeMillis;
      const hit = listings.kept.get(view.key);
      const answered =
        hit !== undefined && now - hit.at < LISTING_FRESH_FOR_MS
          ? hit.answer.value.find((entry) => entry.tool.name === remote)
          : undefined;
      if (answered !== undefined) return answered;
      return Option.getOrUndefined((yield* keptEntry(remote, view)).entry);
    }).pipe(Effect.orElseSucceed(() => undefined));
  const instructionsKey = Effect.map(
    callerScope,
    (scope) => `apps/remote-mcp/instructions/${url}/${prefix ?? ""}/${scope}`,
  );
  const keepInstructions = (store: KeyValueStore.KeyValueStore, server: Opened) =>
    Effect.flatMap(instructionsKey, (key) =>
      server.instructions === undefined && server.serverInfo?.icons === undefined
        ? store.remove(key)
        : store.set(
            key,
            JSON.stringify({
              title: server.serverInfo?.title,
              text: server.instructions ?? "",
              icons: server.serverInfo?.icons,
            }),
          ),
    ).pipe(Effect.ignore);
  const openedBy = (client: McpClient.McpClient): Opened => ({
    instructions: client.instructions,
    serverInfo: client.serverInfo,
  });
  /**
   * Every page of the remote's tools, each page asked with `page`. Like Effect's client, it
   * leaves out a tool that must run as a task (`execution.taskSupport: "required"`), which a
   * plain call cannot run.
   */
  const toolPages = <E, Q>(page: (cursor: string | undefined) => Effect.Effect<unknown, E, Q>) =>
    scanned(
      "tools/list",
      (cursor) =>
        page(cursor).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ListedPage)),
          Effect.map((listedPage) => ({
            items: listedPage.tools.filter((tool) => !requiresTask(tool)),
            next: listedPage.nextCursor,
          })),
        ),
      Schema.decodeUnknownEffect(McpSchema.Tool),
      deadline,
    );
  const listedKeeping = Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    return yield* connected(
      "tools/list",
      (client) => Effect.tap(client.listTools(), () => keepInstructions(store, openedBy(client))),
      (exchange) =>
        toolPages((cursor) =>
          exchange("tools/list", cursor === undefined ? {} : { cursor }, (answer) =>
            cursor === undefined ? keepInstructions(store, openedOf(answer)) : Effect.void,
          ),
        ),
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
      let captured = false;
      const listed = yield* toolPages((cursor) =>
        exchanged(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          capabilities,
          undefined,
          undefined,
          cursor === undefined
            ? (answer) => {
                captured = true;
                return keepInstructions(store, openedOf(answer));
              }
            : undefined,
        ),
      );
      if (!captured)
        yield* connected(
          "server/discover",
          (client) => keepInstructions(store, openedBy(client)),
          () => Effect.void,
        ).pipe(Effect.ignore);
      return listed;
    });
  /**
   * The remote server's tools for the caller, as kept: each without Executor's own `_meta`, with
   * the revision of its definition.
   */
  const remoteListing = (view: ListingView) =>
    (view.capabilities.extensions === undefined
      ? listedKeeping
      : listedThrough(view.capabilities)
    ).pipe(
      Effect.map((tools) => tools.filter((tool) => Parts.serves(options.operations, tool.name))),
      Effect.tap(reportProvided),
      Effect.map((tools) => tools.map(withoutExecutorMeta)),
      Effect.flatMap((tools) =>
        Effect.map(
          keepListed(tools, view).pipe(Effect.orElseSucceed(() => new Map<string, string>())),
          (revisions) => tools.map((tool) => ({ tool, revision: revisions.get(tool.name) })),
        ),
      ),
    );
  /**
   * The caller's listing: one remote listing for every caller with the same view that asks while
   * it runs, and the same answer again for {@link LISTING_FRESH_FOR_MS}. The member accounts the
   * listing read are noted for each caller, so an account unlinked since is still left out.
   */
  const remoteTools = (refresh = false) =>
    Effect.gen(function* () {
      const view = yield* listingView;
      const { key } = view;
      const { listings } = stateOf(yield* KeyValueStore.KeyValueStore);
      const now = yield* Clock.currentTimeMillis;
      const hit = refresh ? undefined : listings.kept.get(key);
      const answer =
        hit !== undefined && now - hit.at < LISTING_FRESH_FOR_MS
          ? hit.answer
          : yield* listings.listing.run(
              key,
              Accounts.accountsReadBy(remoteListing(view)).pipe(
                Effect.tap((answer) =>
                  Effect.map(Clock.currentTimeMillis, (at) =>
                    keepListing(listings.kept, key, { at, answer }),
                  ),
                ),
              ),
            );
      yield* Accounts.notedRead(answer.accounts);
      return answer.value;
    });
  const refreshedTool = (remote: string) =>
    Effect.map(Parts.listedWhenLinked(options.http, remoteTools(true), true), (tools) =>
      tools.find(({ tool }) => tool.name === remote),
    );
  const presented = (tool: McpSchema.Tool, revision: string | undefined) =>
    listed(
      prefix,
      Parts.markedForApproval(
        options.approval,
        Parts.withoutProvided(
          options.provided,
          revision === undefined
            ? tool
            : new McpSchema.Tool({
                ...tool,
                _meta: { ...tool._meta, [Parts.REVISION_META]: revision },
              }),
        ),
      ),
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
    asked: Asked,
    tool: unknown,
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
        asked,
        undefined,
        tool,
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
  /**
   * A call's answer, said plainly when the remote asked something mid-call that the part refused:
   * the refusal is logged, a failed answer leads with why, and a successful one stands.
   */
  const afterAsking =
    (name: string, asked: Asked) =>
    <A, E, Q>(call: Effect.Effect<A, E, Q>) =>
      call.pipe(
        Effect.tapError(() =>
          asked.length === 0
            ? Effect.void
            : Effect.logWarning(`RemoteMcp.proxy: ${askedText(label, asked)} (${name})`),
        ),
        Effect.mapError((error) =>
          asked.length === 0
            ? error
            : new RemoteRefused({
                message: `${askedText(label, asked)}; it then answered: ${remoteAnswer(error) ?? `(${failureKind(error)})`}`,
              }),
        ),
        Effect.flatMap((answer) => {
          if (asked.length === 0) return Effect.succeed(answer);
          const refused = Effect.logWarning(
            `RemoteMcp.proxy: ${askedText(label, asked)} (${name})`,
          );
          return Effect.as(
            refused,
            answer instanceof McpSchema.CallToolResult && answer.isError === true
              ? (new McpSchema.CallToolResult({
                  ...answer,
                  content: [
                    McpSchema.TextContent.make({
                      type: "text",
                      text: askedText(label, asked),
                    }),
                    ...answer.content,
                  ],
                }) as A)
              : answer,
          );
        }),
      );
  const remoteCall = (name: string, args: Readonly<Record<string, unknown>>, tool: unknown) =>
    Effect.suspend(() => {
      const asked: Asked = [];
      return Effect.flatMap(
        Effect.all([callerCapabilities, callerContinuing]),
        ([capabilities, continuing]) =>
          exchangedCall(name, args, capabilities, continuing, asked, tool),
      ).pipe(afterAsking(name, asked));
    });
  const listFailed = (error: {
    readonly _tag: string;
    readonly message: string;
  }): Effect.Effect<ReadonlyArray<McpSchema.Tool>, McpSchema.McpErrorBase> =>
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
      list: Parts.listedWhenLinked(options.http, remoteTools(), true).pipe(
        Effect.map((tools) =>
          tools
            .map(({ tool, revision }) => presented(tool, revision))
            .filter((tool) => owns(prefixes, tool.name)),
        ),
        Effect.tapError(warnUndecoded(label, "tools/list")),
        Effect.catch(listFailed),
      ),
      describe: (name) =>
        !owns(prefixes, name) || !Parts.serves(options.operations, remoteName(name))
          ? Effect.succeed(undefined)
          : Effect.gen(function* () {
              const kept = yield* keptListed(remoteName(name));
              if (kept.listed) return kept.found;
              return yield* refreshedTool(remoteName(name));
            }).pipe(
              Effect.map((found) =>
                found === undefined ? undefined : presented(found.tool, found.revision),
              ),
              Effect.catch((error) =>
                Effect.fail(
                  new McpSchema.InternalError({
                    message:
                      error._tag === "NoSession"
                        ? error.message
                        : error._tag === "NotLinked" || error._tag === "NeedsReconnection"
                          ? `The account behind ${label} is not linked, so ${name} cannot be described`
                          : failedText(label, `describe ${name}`, error),
                  }),
                ),
              ),
            ),
      call: (name, args) =>
        !owns(prefixes, name) || !Parts.serves(options.operations, remoteName(name))
          ? Effect.succeed(undefined)
          : Effect.gen(function* () {
              const remote = remoteName(name);
              const called = yield* calledRevision;
              let entry = yield* listedForCall(remote);
              if (called !== undefined && entry?.revision !== called) {
                entry = yield* refreshedTool(remote);
                if (entry?.revision !== called) return changedSinceListed(name);
              }
              const sent = yield* Parts.withProvided(options.provided, args);
              return yield* remoteCall(remote, sent, entry?.tool);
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
  const pages = <A, E, Q>(
    method: string,
    field: "resources" | "resourceTemplates",
    page: (cursor: string | undefined) => Effect.Effect<unknown, E, Q>,
    decode: (item: unknown) => Effect.Effect<A, Schema.SchemaError>,
  ) =>
    scanned(
      method,
      (cursor) =>
        Effect.flatMap(page(cursor), (answered) =>
          field === "resources"
            ? Schema.decodeUnknownEffect(ResourcePage)(answered).pipe(
                Effect.map((found) => ({
                  items: found.resources,
                  next: found.nextCursor,
                })),
              )
            : Schema.decodeUnknownEffect(TemplatePage)(answered).pipe(
                Effect.map((found) => ({
                  items: found.resourceTemplates,
                  next: found.nextCursor,
                })),
              ),
        ),
      decode,
      deadline,
    );
  const cursorOf = (cursor: string | undefined) => (cursor === undefined ? {} : { cursor });
  const decodeResource = (item: unknown) => Schema.decodeUnknownEffect(McpSchema.Resource)(item);
  /**
   * A listing a remote answers with "method not found" is empty, as Effect's client answers for a
   * capability the remote does not advertise: a server that serves no resources or prompts says
   * so that way, and it is not a failure to reach it.
   */
  const unserved = <A, E, R>(list: Effect.Effect<ReadonlyArray<A>, E, R>) =>
    list.pipe(
      Effect.catchIf(
        (error) => answeredError(error)?.code === McpSchema.METHOD_NOT_FOUND_ERROR_CODE,
        () => Effect.succeed([] as ReadonlyArray<A>),
      ),
    );
  const remoteResources = Effect.flatMap(callerCapabilities, (capabilities) =>
    unserved(
      pages(
        "resources/list",
        "resources",
        (cursor) => exchanged("resources/list", cursorOf(cursor), capabilities),
        decodeResource,
      ),
    ),
  );
  const remoteTemplates = Effect.flatMap(callerCapabilities, (capabilities) =>
    unserved(
      pages(
        "resources/templates/list",
        "resourceTemplates",
        (cursor) => exchanged("resources/templates/list", cursorOf(cursor), capabilities),
        (item) => Schema.decodeUnknownEffect(McpSchema.ResourceTemplate)(item),
      ),
    ),
  );
  const remoteRead = (uri: string) =>
    Effect.flatMap(callerCapabilities, (capabilities) =>
      Effect.flatMap(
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
                data: {
                  reason: "remote-failed",
                  kind: failureKind(error),
                  prefix: prefix ?? null,
                },
              }),
            );
  /**
   * A remote's `skill://` resources are its skills' files, which the part serves as skills, under
   * their own names (see `skillsOf`); the app's server reads `skill://` only through skills, so
   * listing them as plain resources would list what cannot be read under that URI.
   */
  const servesAsSkill = (uri: string) => uri.startsWith("skill://");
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
        Effect.map((resources) => resources.filter((resource) => !servesAsSkill(resource.uri))),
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
                  new McpSchema.InternalError({
                    message: failedText(label, `read ${uri}`, error),
                  }),
                ),
          ),
        ),
    });
  };
  const promptsOf = (prefixes: ReadonlyArray<string | null>) =>
    McpServer.promptCatalog({
      list: Effect.flatMap(callerCapabilities, (capabilities) =>
        unserved(
          scanned(
            "prompts/list",
            (cursor) =>
              exchanged("prompts/list", cursorOf(cursor), capabilities).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(PromptPage)),
                Effect.map((page) => ({
                  items: page.prompts,
                  next: page.nextCursor,
                })),
              ),
            Schema.decodeUnknownEffect(McpSchema.Prompt),
          ),
        ),
      ).pipe(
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
          : Effect.flatMap(callerCapabilities, (capabilities) =>
              Effect.flatMap(
                exchanged(
                  "prompts/get",
                  {
                    name: remoteName(name),
                    ...(args === undefined ? {} : { arguments: args }),
                  },
                  capabilities,
                ),
                Schema.decodeUnknownEffect(McpSchema.GetPromptResult),
              ),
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
  /**
   * The remote's events, which only 2026-07-28 defines: a remote that speaks 2025-11-25, or
   * answers `events/list` with "method not found", has none. Only events it delivers by webhook
   * are listed, as only those can be relayed.
   */
  const remoteEvents = Effect.flatMap(spoken, (revision) =>
    revision !== "2026-07-28"
      ? Effect.succeed([] as ReadonlyArray<typeof RemoteEvent.Type>)
      : scanned(
          "events/list",
          (cursor) =>
            exchanged("events/list", cursor === undefined ? {} : { cursor }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(EventsPage)),
              Effect.map((page) => ({ items: page.events, next: page.nextCursor })),
            ),
          Schema.decodeUnknownEffect(RemoteEvent),
        ).pipe(
          Effect.catchIf(
            (error) => answeredError(error)?.code === McpSchema.METHOD_NOT_FOUND_ERROR_CODE,
            () => Effect.succeed([] as ReadonlyArray<typeof RemoteEvent.Type>),
          ),
        ),
  );
  const eventFailure =
    (what: string) =>
    (error: { readonly _tag: string; readonly message: string }): McpSchema.McpErrorBase => {
      if (error._tag === "NoSession")
        return new McpSchema.McpErrorBase({
          code: CALLER_REQUIRED_CODE,
          message: error.message,
          data: { reason: "caller-required", prefix: prefix ?? null },
        });
      const answered = answeredError(error);
      return answered === undefined
        ? new McpSchema.McpErrorBase({
            code: McpSchema.INTERNAL_ERROR_CODE,
            message: failedText(label, what, error),
            data: { reason: "remote-failed", kind: failureKind(error), prefix: prefix ?? null },
          })
        : new McpSchema.McpErrorBase({
            code: answered.code,
            message: `The remote MCP server under ${label} did not ${what}: ${answered.message}`,
            ...(answered.data === undefined ? {} : { data: answered.data as Schema.Json }),
          });
    };
  const eventsOf = (prefixes: ReadonlyArray<string | null>) =>
    McpServer.eventCatalog({
      list: remoteEvents.pipe(
        Effect.map((events) =>
          events.flatMap((event) => {
            if (!event.delivery.includes("webhook")) return [];
            const name = prefix === undefined ? event.name : `${prefix}.${event.name}`;
            return owns(prefixes, name)
              ? [{ ...event, name, delivery: ["webhook"] } satisfies McpServer.CatalogEvent]
              : [];
          }),
        ),
        Effect.tapError(warnUndecoded(label, "events/list")),
        Effect.catch(listFailure("list its events")),
      ),
      subscribe: (request) =>
        !owns(prefixes, request.name)
          ? Effect.succeed(undefined)
          : exchanged("events/subscribe", {
              name: remoteName(request.name),
              ...(request.arguments === undefined ? {} : { arguments: request.arguments }),
              delivery: request.delivery,
              ...(request.ttlMs === undefined ? {} : { ttlMs: request.ttlMs }),
            }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(RemoteGrant)),
              Effect.map((grant): McpServer.EventGrant => ({
                id: grant.id,
                refreshBefore: grant.refreshBefore,
                cursor: grant.cursor ?? null,
                ...(grant.truncated === undefined ? {} : { truncated: grant.truncated }),
              })),
              Effect.mapError(eventFailure(`subscribe to ${request.name}`)),
            ),
      unsubscribe: (request) =>
        !owns(prefixes, request.name)
          ? Effect.succeed(undefined)
          : exchanged("events/unsubscribe", {
              name: remoteName(request.name),
              ...(request.arguments === undefined ? {} : { arguments: request.arguments }),
              delivery: request.delivery,
            }).pipe(
              Effect.as(true as const),
              Effect.mapError(eventFailure(`unsubscribe from ${request.name}`)),
            ),
    });
  const namespace = RemoteSkills.namespaceOf(prefix);
  const unnamed = namespace === "";
  const served = (
    client: McpClient.McpClient,
    skill: McpSchema.Skill,
    reads: Semaphore.Semaphore,
  ) =>
    Effect.flatMap(RemoteSkills.servedSkill(client, namespace, skill, reads), (answer) =>
      "files" in answer
        ? Effect.succeed(answer)
        : Effect.as(
            Effect.logWarning(
              `RemoteMcp.proxy: left out the skill ${answer.uri} of the remote MCP server under ${label}: ${answer.reason}`,
            ),
            undefined,
          ),
    );
  /**
   * The remote's skills, through Effect's client: its `readSkillResource` checks every file
   * against the digest, size and frontmatter the remote listed, and the client keeps that
   * listing's session, so a part reads its skills as one handshake and then a read per file.
   */
  const remoteSkills = connected(
    "skills/list",
    (client) =>
      client
        .listSkills({
          onInvalidSkill: ({ error }) =>
            Effect.logWarning(
              `RemoteMcp.proxy: left out a skill the remote MCP server under ${label} listed: ${error.message}`,
            ),
        })
        .pipe(
          Effect.flatMap((skills) =>
            Effect.flatMap(Semaphore.make(RemoteSkills.FILES_AT_ONCE), (reads) =>
              Effect.forEach(skills, (skill) => served(client, skill, reads), {
                concurrency: SKILLS_AT_ONCE,
              }),
            ),
          ),
          Effect.map((skills) => skills.filter(Predicate.isNotUndefined)),
        ),
    () => Effect.succeed([]),
    [],
    { skills: true },
  );
  /**
   * The skill holding `uri`, read from the remote without listing: each remote `SKILL.md` the URI
   * may belong to, nearest first, asked by `skills/get` until one holds it. A remote that answers
   * one with a JSON-RPC error (no such skill) is asked the next. Like the listing, it stays on
   * Effect's client: serving the skill reads its files with the client's digest checks.
   */
  const remoteSkillAt = (uri: string) =>
    connected(
      "skills/get",
      (client) =>
        Effect.gen(function* () {
          for (const candidate of RemoteSkills.remoteCandidates(namespace, uri)) {
            const got = yield* client.getSkill({ uri: candidate }).pipe(
              Effect.map((skill) => skill as McpSchema.Skill | undefined),
              Effect.catchIf(RemoteSkills.answeredWithError, () => Effect.succeed(undefined)),
            );
            if (got === undefined) continue;
            const servedAt = RemoteSkills.servedUri(namespace, got.uri);
            if (
              servedAt === undefined ||
              !RemoteSkills.holds(got, RemoteSkills.remoteFileUri(got.uri, servedAt, uri))
            )
              continue;
            return yield* served(client, got, yield* Semaphore.make(RemoteSkills.FILES_AT_ONCE));
          }
          return undefined;
        }),
      () => Effect.succeed(undefined),
      [],
      { skills: true },
    );
  const skillsOf = McpServer.skillCatalog({
    list: unnamed
      ? Effect.as(
          Effect.logWarning(
            `RemoteMcp.proxy: the prefix ${label} has no letter or digit to name its skills with, so none of its remote's skills is served`,
          ),
          [],
        )
      : remoteSkills.pipe(
          Effect.tapError(warnUndecoded(label, "skills/list")),
          Effect.catch(listFailure("list its skills")),
        ),
    read: (uri) =>
      unnamed || RemoteSkills.remoteCandidates(namespace, uri).length === 0
        ? Effect.succeed(undefined)
        : remoteSkillAt(uri).pipe(
            Effect.catch((error) =>
              error._tag === "NoSession" ||
              error._tag === "NotLinked" ||
              error._tag === "NeedsReconnection"
                ? Effect.succeed(undefined)
                : Effect.fail(
                    new McpSchema.InternalError({
                      message: failedText(label, `read the skill at ${uri}`, error),
                    }),
                  ),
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
        skillsOf,
        eventsOf(prefixes),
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
        ).connected(
          "tools/list",
          (client) =>
            Effect.as(client.listTools(), client.serverInfo?.title ?? client.serverInfo?.name),
          (exchange) =>
            Effect.gen(function* () {
              const opened: { name?: string | undefined } = {};
              yield* exchange("tools/list", {}, (answer) =>
                Effect.sync(() => {
                  const info = openedOf(answer).serverInfo;
                  opened.name = info?.title ?? info?.name;
                }),
              ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ListedPage)));
              return opened.name;
            }),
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

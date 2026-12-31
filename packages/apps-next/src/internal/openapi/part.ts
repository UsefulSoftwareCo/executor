/**
 * An OpenAPI document's operations as tools of the app's own MCP server, called
 * as the caller. Each operation is one tool, `<prefix>.<operationId>`, whose
 * input is `{ path, query, headers, cookie, querystring, body, contentType }` as
 * the operation declares them. Every request goes to `allowedOrigin` alone,
 * sent with the HTTP client the author gives for the caller.
 *
 * ```ts
 * import { OpenApi } from "apps/openapi"
 * import { Effect } from "effect"
 * import { accounts } from "./accounts.ts"
 *
 * export const Stripe = OpenApi.tools({
 *   prefix: "stripe",
 *   description: "Stripe customers, charges and refunds.",
 *   source: { url: "https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json" },
 *   allowedOrigin: "https://api.stripe.com",
 *   http: Effect.map(accounts.app.stripe, (account) => account.http),
 * })
 * ```
 */
import { Duration, Effect, Layer, Option, Predicate, Schema, Stream } from "effect";
import { McpSchema } from "effect/ai";
import { HttpClient, HttpClientRequest, HttpServerRequest } from "effect/http";
import { CALL_HEADER } from "../../contract.ts";
import * as Accounts from "../../Accounts.ts";
import * as McpServer from "../../McpServer.ts";
import * as Parts from "../../Parts.ts";
import type { RemoteHttp } from "../../RemoteMcp.ts";
import type * as Session from "../../Session.ts";
import { defaultOpenapiResponseLimits, type OpenapiOperation } from "./copied/contracts/openapi.ts";
import { maxNesting, nestsWithin } from "../nesting.ts";
import * as Stored from "./stored.ts";
import { isAccountError, sameOrigin } from "../same-origin-http.ts";
import type { Patch } from "./patches.ts";
import { preparedFor } from "./prepared.ts";
import * as Provided from "./provided.ts";
import { openapiToolsEffect } from "./copied/implementation/openapi.ts";

/** Where the document comes from: an address, or the document itself (parsed JSON). */
export type Source = { readonly url: string } | { readonly document: unknown };

export interface Options<R = never> extends Parts.PartOptions<R> {
  /**
   * The first segment of every tool's name: `stripe` lists `stripe.GetCustomers`. Leave it
   * out to list operations under their own names. One server may have one part without a
   * prefix.
   */
  readonly prefix?: string | undefined;
  /** What these tools are for, in a sentence. It heads the part where tools are listed. */
  readonly description: string;
  readonly source: Source;
  /**
   * The origin, or origins, every request goes to: `https://api.stripe.com`. Operations whose
   * server is elsewhere are left out, and nothing is ever sent anywhere else.
   */
  readonly allowedOrigin: string | ReadonlyArray<string>;
  /**
   * How to reach the API, run on each request so it is the caller's:
   * `Effect.map(accounts.user.x.mine, (account) => account.http)` for each member's own
   * account. Default: the app's own `HttpClient`, for an open API.
   */
  readonly http?:
    | Effect.Effect<RemoteHttp, Session.NoSession | Accounts.AccountError, R>
    | undefined;
  /** JSON Pointer edits applied to the document before it is compiled, to fix a poor one. */
  readonly patches?: ReadonlyArray<Patch> | undefined;
  /** Put between every operation's server and its path. */
  readonly pathPrefix?: string | undefined;
  /** The server every operation is called on, in place of the document's own `servers`. */
  readonly baseUrl?: string | undefined;
  /**
   * How long a `{ url }` document is used before a listing fetches it again. Past it, a listing
   * answers the stored copy and fetches the document in the background. A call uses the stored
   * copy whatever its age. Default 5 minutes.
   */
  readonly freshFor?: Duration.Input | undefined;
  /**
   * How long after that the stored copy is still listed when fetching it again fails, with a
   * warning in the app's log; a failed fetch is tried again after 30 seconds, then twice as long
   * each time, up to an hour, or at the first listing after a deploy. A fetch in the background
   * is stopped after 20 seconds and counts as a failed one. Past `staleFor`, a listing fetches the
   * document inside its request, and its failure is the listing's. Default 1 day.
   */
  readonly staleFor?: Duration.Input | undefined;
}

export type { Patch } from "./patches.ts";

/** What kind of failure an operation's answer was, from its HTTP status, as `RemoteMcp`'s are. */
export type FailureKind = "unauthorized" | "forbidden" | "rate_limited" | "unavailable" | "failed";

const prefixPattern = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;

const operationIdPattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/u;

const maxBodyBytes = 16 * 1024 * 1024;

const bodilessStatuses = new Set([101, 103, 204, 205, 304]);

const kindOfStatus = (status: number, retryAfter: string | undefined): FailureKind =>
  status === 401
    ? "unauthorized"
    : status === 429 || (status === 403 && retryAfter !== undefined)
      ? "rate_limited"
      : status === 403
        ? "forbidden"
        : status >= 500
          ? "unavailable"
          : "failed";

/** GET, HEAD and OPTIONS read; every other method writes. */
export const isReadOnlyMethod = (method: string) =>
  method === "GET" || method === "HEAD" || method === "OPTIONS";

const ownName = (operationId: string | undefined, generated: string) =>
  operationId !== undefined && operationIdPattern.test(operationId) ? operationId : generated;

const toolNameOf = (operation: OpenapiOperation) => ownName(operation.operationId, operation.name);

const missingRoute = (error: unknown) =>
  (Predicate.isTagged(error, "OpenapiError") ||
    Predicate.isTagged(error, "OpenapiResponseError")) &&
  Predicate.hasProperty(error, "status") &&
  (error.status === 404 || error.status === 405);

const sourceNames = (operation: OpenapiOperation) => [
  ...new Set([toolNameOf(operation), operation.operationId ?? operation.name, operation.name]),
];

const result = (value: unknown) =>
  McpSchema.CallToolResult.make({
    content: [
      McpSchema.TextContent.make({
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value ?? null),
      }),
    ],
    ...(Predicate.isObject(value) && !Array.isArray(value)
      ? { structuredContent: value as Record<string, unknown> }
      : {}),
  });

const failed = (text: string, structured: Record<string, unknown>) =>
  McpSchema.CallToolResult.make({
    isError: true,
    content: [McpSchema.TextContent.make({ type: "text", text })],
    structuredContent: structured,
  });

const decodeCalledRevision = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ revision: Schema.optional(Schema.String) })),
);

/**
 * A part of the app's MCP server that turns an OpenAPI document into tools.
 *
 * **Details**
 *
 * - Names: each operation is listed as `<prefix>.<operationId>`, or under the
 *   name today's format generates when it has no usable operationId. The
 *   naming rule between parts is `RemoteMcp.proxy`'s: a name under a part's
 *   prefix belongs to that part, one part may go without a prefix, and two
 *   parts with one prefix fail the app at start.
 * - Read-only: a GET, HEAD or OPTIONS operation is read-only; every other is
 *   not.
 * - Credentials: the part sends what `http` puts on the request, and nothing
 *   from the document's security schemes. A call with no linked account
 *   answers an error result whose `structuredContent` is `{ _tag: "NotLinked"
 *   | "NeedsReconnection", account, owner, url }`.
 * - Redirects: a 301, 302, 307 or 308 is followed by hand within the request's
 *   own origin, up to three times. One to another origin is not followed: the
 *   call fails, and the app's log names the origin, so a member's credential
 *   never leaves `allowedOrigin`.
 * - Options (`Parts.PartOptions`): `operations` allows or blocks operations by
 *   operationId or by the name today's format generates; one left out is
 *   neither listed nor callable. `approval` marks every listed tool for
 *   Executor to ask the part before a call. `provided` fills a path, query or
 *   header parameter, or a top-level body property, of that name as the
 *   caller, and takes it out of the listed schema; a provided name no
 *   operation takes fails the listing, so the deploy that lists it says so.
 * - Failures: an operation's failure is an error result naming the part and a
 *   {@link FailureKind} read from the HTTP status. An error the document
 *   declares for that status follows, as the API's own answer.
 */
export const tools = <R = never>(
  options: Options<R>,
): Layer.Layer<never, never, McpServer.ToolCatalogs | Stored.StoredRequirements | R> => {
  if (options.prefix !== undefined && !prefixPattern.test(options.prefix))
    throw new Error(
      `OpenApi.tools: "${options.prefix}" must start with a letter or _ and hold no dot`,
    );
  if (options.description.trim() === "")
    throw new Error("OpenApi.tools: give the part a description of what its tools are for");
  const { prefix } = options;
  const allowed = (
    typeof options.allowedOrigin === "string" ? [options.allowedOrigin] : options.allowedOrigin
  ).map((origin) => new URL(origin).origin);
  if (allowed.length === 0) throw new Error("OpenApi.tools: allowedOrigin names no origin");
  const label = prefix === undefined ? allowed.join(", ") : `"${prefix}"`;
  const nameFor = (operationId: string | undefined, generated: string) =>
    prefix === undefined
      ? ownName(operationId, generated)
      : `${prefix}.${ownName(operationId, generated)}`;
  const listedName = (operation: OpenapiOperation) =>
    nameFor(operation.operationId, operation.name);
  const bareName = (name: string) => (prefix === undefined ? name : name.slice(prefix.length + 1));
  const stored = Stored.make({
    namespace: `apps/openapi/${prefix ?? ".unprefixed"}`,
    source: options.source,
    allowedOrigin: allowed.length === 1 ? (allowed[0] as string) : allowed,
    patches: options.patches ?? [],
    pathPrefix: options.pathPrefix,
    baseUrl: options.baseUrl,
    freshFor: Duration.fromInputUnsafe(options.freshFor ?? "5 minutes"),
    staleFor: Duration.fromInputUnsafe(options.staleFor ?? "1 day"),
    listedName,
    nameFor,
    sourceNames,
    readOnly: isReadOnlyMethod,
  });
  const requested = Effect.gen(function* () {
    const author: RemoteHttp =
      options.http === undefined ? yield* HttpClient.HttpClient : yield* options.http;
    const { http, surfaced } = yield* sameOrigin(author, allowed, label, "OpenApi.tools");
    const exchange = (web: Request) =>
      Effect.gen(function* () {
        if (!allowed.includes(new URL(web.url).origin))
          return yield* Effect.fail(
            new Error(`OpenApi.tools: a request under ${label} left allowedOrigin`),
          );
        const body =
          web.body === null
            ? undefined
            : new Uint8Array(yield* Effect.promise(() => web.arrayBuffer()));
        const headers: Record<string, string> = {};
        web.headers.forEach((value, name) => {
          headers[name] = value;
        });
        const base = HttpClientRequest.make(web.method as "GET")(web.url).pipe(
          HttpClientRequest.setHeaders(headers),
        );
        const request =
          body === undefined
            ? base
            : HttpClientRequest.bodyUint8Array(
                base,
                body,
                headers["content-type"] ?? "application/octet-stream",
              );
        const response = yield* http.execute(request);
        const bodiless = web.method === "HEAD" || bodilessStatuses.has(response.status);
        const chunks = bodiless
          ? []
          : yield* response.stream.pipe(
              Stream.limitBytes(maxBodyBytes + 1, () =>
                Stream.fail(new Error("The answer is larger than 16 MiB")),
              ),
              Stream.runCollect,
              Effect.timeoutOrElse({
                duration: defaultOpenapiResponseLimits.readTimeoutMs,
                orElse: () =>
                  Effect.fail(
                    new Error(
                      `The answer did not finish within ${defaultOpenapiResponseLimits.readTimeoutMs / 1000} seconds`,
                    ),
                  ),
              }),
            );
        const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        return new Response(bodiless ? null : bytes, {
          status: response.status,
          headers: response.headers as Record<string, string>,
        });
      });
    const context = yield* Effect.context<never>();
    const fetch: typeof globalThis.fetch = (input, init) => {
      const web = new Request(input, init);
      return Effect.runPromiseWith(context)(exchange(web), { signal: web.signal });
    };
    return { fetch, surfaced };
  });
  const claimed = Effect.gen(function* () {
    const catalogs = yield* McpServer.ToolCatalogs;
    const own = prefix ?? null;
    if (catalogs.prefixes.includes(own))
      return yield* Effect.die(
        new Error(
          own === null
            ? "OpenApi.tools: two parts without a prefix in one MCP server cannot be told apart at call time; give at least one of them a prefix"
            : `OpenApi.tools: two parts with the prefix "${own}" in one MCP server cannot be told apart at call time; give each its own`,
        ),
      );
    catalogs.prefixes.push(own);
    return catalogs.prefixes;
  });
  const owns = (prefixes: ReadonlyArray<string | null>, name: string) =>
    prefix !== undefined
      ? name.startsWith(`${prefix}.`)
      : !prefixes.some((other) => other !== null && name.startsWith(`${other}.`));
  const listFailure = (error: Stored.OpenapiLoadError) =>
    new McpSchema.McpErrorBase({
      code: McpSchema.INTERNAL_ERROR_CODE,
      message: `The OpenAPI document under ${label} could not be read: ${error.message}`,
      data: { reason: "remote-failed", kind: error.kind, prefix: prefix ?? null },
    });
  const runFailure = (name: string, error: unknown): McpSchema.CallToolResult => {
    if (Predicate.isTagged(error, "NotLinked") || Predicate.isTagged(error, "NeedsReconnection")) {
      const linked = error as Accounts.NotLinked | Accounts.NeedsReconnection;
      return failed(linked.message, {
        _tag: linked._tag,
        account: linked.account,
        owner: linked.owner,
        ...(linked.url === undefined ? {} : { url: linked.url }),
      });
    }
    if (
      Predicate.isTagged(error, "OpenapiError") &&
      Predicate.hasProperty(error, "reason") &&
      error.reason === "invalid_input"
    )
      return failed(`The input does not fit ${name}'s schema`, { kind: "invalid_input" });
    if (Predicate.isTagged(error, "OpenapiResponseError")) {
      const declared = error as unknown as { status: number; code: string; message: string };
      const kind = kindOfStatus(declared.status, undefined);
      return failed(
        `Calling ${name} on the API under ${label} failed (${kind}): ${declared.code}: ${declared.message}`,
        { kind, status: declared.status, code: declared.code },
      );
    }
    const status =
      Predicate.hasProperty(error, "status") && typeof error.status === "number"
        ? error.status
        : undefined;
    const kind: FailureKind =
      Predicate.isTagged(error, "ProviderError") && Predicate.hasProperty(error, "reason")
        ? error.reason === "rejected"
          ? "forbidden"
          : (error.reason as FailureKind)
        : status === undefined
          ? Predicate.isTagged(error, "AccountUnavailable") ||
            Predicate.isTagged(error, "NetworkRefused") ||
            Predicate.isTagged(error, "OpenapiError")
            ? "unavailable"
            : "failed"
          : kindOfStatus(status, undefined);
    return failed(`Calling ${name} on the API under ${label} failed (${kind})`, {
      kind,
      ...(status === undefined ? {} : { status }),
    });
  };
  const servesAny = (names: ReadonlyArray<string>) => {
    const operations = options.operations;
    if (operations === undefined) return true;
    return operations.allow !== undefined
      ? names.some((name) => Parts.serves(operations, name))
      : names.every((name) => Parts.serves(operations, name));
  };
  const providedKeys = Object.keys(options.provided ?? {});
  const resolve = (prefixes: ReadonlyArray<string | null>, name: string) =>
    !owns(prefixes, name)
      ? Effect.succeed(undefined)
      : stored.pipe(
          Effect.flatMap((part) => part.operation(name)),
          Effect.map((resolved) =>
            resolved === undefined
              ? undefined
              : "leftOut" in resolved
                ? servesAny([bareName(name)])
                  ? resolved
                  : undefined
                : servesAny(sourceNames(resolved.operation))
                  ? resolved
                  : undefined,
          ),
          Effect.mapError(
            (error) => new McpSchema.InternalError({ message: listFailure(error).message }),
          ),
        );
  const calledRevision = Effect.map(
    Effect.serviceOption(HttpServerRequest.HttpServerRequest),
    (request) =>
      Option.isNone(request)
        ? undefined
        : Option.match(decodeCalledRevision(request.value.headers[CALL_HEADER] ?? ""), {
            onNone: () => undefined,
            onSome: (call) => call.revision,
          }),
  );
  const placedFor = (resolved: Stored.Resolved) =>
    Provided.placedIn(
      Provided.fieldsOf(resolved.operation.input, resolved.definitions),
      providedKeys,
    );
  const toolOf = (tool: Stored.Summary | Stored.ListedTool) =>
    Parts.markedForApproval(
      options.approval,
      new McpSchema.Tool({
        name: tool.name,
        description: tool.description,
        inputSchema: (!("inputSchema" in tool)
          ? { type: "object" }
          : Provided.withoutPlaced(
              tool.inputSchema,
              Provided.placedIn(tool.fields, providedKeys),
            )) as McpSchema.Tool["inputSchema"],
        ...(!("outputSchema" in tool) || tool.outputSchema === undefined
          ? {}
          : { outputSchema: tool.outputSchema as McpSchema.Tool["outputSchema"] }),
        annotations: { readOnlyHint: tool.readOnly },
        _meta: { [Parts.REVISION_META]: tool.revision },
      }),
    );
  /**
   * The tools of a listing this request is served, each made by `toolOf`; a provided name no
   * listed operation takes fails it, so the deploy that lists it says so.
   */
  const servedOf =
    (prefixes: ReadonlyArray<string | null>) =>
    <T extends Stored.Summary, RR>(
      read: (part: Stored.Stored) => Effect.Effect<ReadonlyArray<T>, Stored.OpenapiLoadError, RR>,
    ) =>
      stored.pipe(
        Effect.flatMap((part) => Parts.listedWhenLinked(options.http, read(part), false)),
        Effect.tapError((error) =>
          error.detail === undefined
            ? Effect.void
            : Effect.logWarning(
                `OpenApi.tools: the document under ${label} could not be listed: ${error.message}. ${error.detail}`,
              ),
        ),
        Effect.mapError(listFailure),
        Effect.flatMap((listed) => {
          const served = listed.filter(
            (tool) => owns(prefixes, tool.name) && servesAny(tool.source),
          );
          const placedAnywhere = new Set(
            served.flatMap((tool) => Object.keys(Provided.placedIn(tool.fields, providedKeys))),
          );
          const unused = providedKeys.filter((key) => !placedAnywhere.has(key));
          return unused.length === 0
            ? Effect.succeed(served.map(toolOf))
            : Effect.fail(
                new McpSchema.McpErrorBase({
                  code: McpSchema.INTERNAL_ERROR_CODE,
                  message: `OpenApi.tools under ${label}: no operation takes the provided ${unused.map((key) => `"${key}"`).join(", ")}; remove it or correct its name`,
                  data: {
                    reason: "provided-unused",
                    kind: "failed",
                    names: unused,
                    prefix: prefix ?? null,
                  },
                }),
              );
        }),
      );
  const catalogOf = (prefixes: ReadonlyArray<string | null>) =>
    McpServer.toolCatalog({
      ...(prefix === undefined ? {} : { name: prefix }),
      describe: (name) =>
        resolve(prefixes, name).pipe(
          Effect.flatMap((resolved) =>
            resolved === undefined || "leftOut" in resolved
              ? Effect.succeed(undefined)
              : Effect.map(stored, (part) =>
                  toolOf(
                    part.listedOf(
                      resolved.operation,
                      resolved.definitions,
                      name,
                      resolved.revision,
                    ),
                  ),
                ),
          ),
          Effect.mapError(
            (error) =>
              new McpSchema.InternalError({
                message: "message" in error ? String(error.message) : String(error),
              }),
          ),
        ),
      approval: (name, args) =>
        resolve(prefixes, name).pipe(
          Effect.flatMap((resolved) =>
            resolved === undefined || "leftOut" in resolved
              ? Effect.succeed(undefined)
              : Effect.map(
                  Parts.approvalOf(
                    options.approval,
                    bareName(name),
                    Provided.withoutPlacedValues(args, placedFor(resolved)),
                  ),
                  (approval): McpServer.DecidedApproval => ({
                    approval,
                    revision: resolved.revision,
                  }),
                ),
          ),
          Effect.orElseSucceed((): "ask" => "ask"),
        ),
      list: servedOf(prefixes)((part) => part.listed),
      summaries: servedOf(prefixes)((part) => part.summaries),
      call: (name, args) =>
        Effect.gen(function* () {
          const resolved = yield* resolve(prefixes, name);
          if (resolved === undefined) return undefined;
          if ("leftOut" in resolved) {
            const { method, path, code, reason } = resolved.leftOut;
            return failed(
              `${name} (${method} ${path}) is in the document but was left out: ${reason}`,
              {
                kind: "left_out",
                code,
                method,
                path,
              },
            );
          }
          const { operation, definitions, revision } = resolved;
          const placed = placedFor(resolved);
          const listedRevision = yield* calledRevision;
          if (listedRevision !== undefined && listedRevision !== revision)
            return failed(`The tool ${name} changed since it was listed`, { kind: "changed" });
          return yield* Effect.gen(function* () {
            const values = yield* Effect.forEach(Object.entries(placed), ([key, group]) =>
              Effect.map(
                (options.provided ?? {})[key] ?? Effect.succeed(undefined),
                (value) => [key, group, value] as const,
              ),
            );
            const sent = Provided.withPlaced(args, values);
            const { fetch, surfaced } = yield* requested;
            const unsecured = { ...operation, request: { ...operation.request, security: [] } };
            const prepared = yield* preparedFor(revision, unsecured, definitions);
            const built = yield* openapiToolsEffect(
              {
                operations: [unsecured],
                definitions,
                methods: {},
                oauth: [],
                fetch,
              },
              new Map([[unsecured.name, prepared]]),
            );
            const tool = built[operation.name];
            if (tool === undefined) return undefined;
            return yield* tool.run(undefined, sent as Schema.Json).pipe(
              surfaced,
              Effect.map((answer) =>
                nestsWithin(answer)
                  ? result(answer)
                  : failed(
                      `The API under ${label} answered ${name} with JSON that nests deeper than ${maxNesting} levels`,
                      { kind: "failed" },
                    ),
              ),
              Effect.catch((error) =>
                Predicate.isTagged(error, "AccountUnavailable")
                  ? Effect.as(
                      Effect.logWarning(
                        `OpenApi.tools: ${(error as Accounts.AccountError).message}`,
                      ),
                      runFailure(name, error),
                    )
                  : !isAccountError(error) && missingRoute(error)
                    ? Effect.map(
                        Effect.flatMap(stored, (part) => part.recheck(name)),
                        (present) => (present ? runFailure(name, error) : undefined),
                      )
                    : Effect.succeed(runFailure(name, error)),
              ),
            );
          }).pipe(
            Effect.catch((error) =>
              Predicate.isTagged(error, "NoSession")
                ? Effect.fail(
                    new McpSchema.InternalError({
                      message: (error as Session.NoSession).message,
                    }),
                  )
                : Effect.succeed(runFailure(name, error)),
            ),
          );
        }),
    });
  return Layer.unwrap(Effect.map(claimed, catalogOf));
};

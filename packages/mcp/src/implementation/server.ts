import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Predicate,
  Schema,
  Stream,
  Tracer,
  type Scope,
} from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ElicitationMode } from "../contracts/elicitation.ts";
import { defaultToolMode } from "../contracts/tool-mode.ts";
import {
  McpToolkit,
  NativeMcpToolkit,
  BrowserMcpToolkit,
  type McpOptions,
} from "../contracts/tools.ts";
import type { BrowserExecutionResult } from "../contracts/browser-tools.ts";
import type { BrowserApprovals, BrowserDelivery } from "../contracts/browser.ts";
import {
  ExecutionRejected,
  type CallInput,
  type McpExecutionResult,
} from "../contracts/execute.ts";
import { makeExecutions } from "./executions.ts";
import { executeNative } from "./native-elicitation.ts";
import { callTools, describeCatalog, executeProgram, searchCatalog } from "./execute.ts";
import { decodeSkillsInput, skills } from "./skills.ts";
import { skillCatalog } from "./skill-catalog.ts";
import { eventsHandler } from "./events.ts";
import { withOperationSpan } from "./telemetry.ts";
import { makeNativeApps } from "./native-apps.ts";
import { type CatalogListing, CurrentCatalogListing, makeNativeCatalog } from "./native-catalog.ts";
import { rewriteResponse, type JsonRpcId, type ResultRewriter } from "./surface-response.ts";
import {
  CurrentSurfaceRequest,
  internalSurfaceTool,
  resolveSurfaceCall,
  surfaceInstructions,
  surfaceLayer,
  surfaceListing,
  surfaceProbe,
  type SurfaceDispatch,
  type SurfaceRequest,
} from "./surface-tools.ts";
import { decodeDirectCursor, operationPath, type DirectCursor } from "./tool-surface.ts";

interface RequestEntry {
  readonly id?: JsonRpcId | undefined;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
}

const registersNative = (
  body: string,
  entries: ReadonlyArray<RequestEntry> | undefined,
  known: { readonly tool: (name: string) => boolean; readonly page: (uri: string) => boolean },
) => {
  if (entries === undefined)
    return /"method"\s*:\s*"(?:tools\/list|tools\/call|resources\/read)"/u.test(body);
  return entries.some(({ method, params }) => {
    if (method === "tools/list") return true;
    if (method === "tools/call")
      return (
        typeof params?.["name"] !== "string" ||
        (params["name"].includes(".") && !known.tool(params["name"]))
      );
    if (method === "resources/read")
      return typeof params?.["uri"] !== "string" || !known.page(params["uri"]);
    return false;
  });
};

const JsonRpcEntry = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeEntry = Schema.decodeUnknownOption(JsonRpcEntry);

const parseRequestBody = (body: string) => {
  const decoded = decodeJson(body);
  if (Option.isNone(decoded)) return undefined;
  const raw = decoded.value;
  if (Array.isArray(raw)) {
    const entries = raw.flatMap((item) => {
      const parsed = decodeEntry(item);
      return Option.isSome(parsed) ? [parsed.value] : [];
    });
    return { raw, batch: true as const, entries };
  }
  const parsed = decodeEntry(raw);
  return Option.isNone(parsed)
    ? undefined
    : { raw, batch: false as const, entries: [parsed.value] };
};

const ClientNamed = Schema.Struct({
  clientInfo: Schema.optional(Schema.Struct({ name: Schema.String })),
  _meta: Schema.optional(
    Schema.Struct({
      "io.modelcontextprotocol/clientInfo": Schema.optional(Schema.Struct({ name: Schema.String })),
    }),
  ),
});
const decodeClientNamed = Schema.decodeUnknownOption(ClientNamed);
const clientNameOf = (params: unknown) => {
  const named = decodeClientNamed(params);
  return Option.isNone(named)
    ? undefined
    : (named.value._meta?.["io.modelcontextprotocol/clientInfo"]?.name ??
        named.value.clientInfo?.name);
};

const withJsonBody = (
  request: HttpServerRequest.HttpServerRequest,
  body: string,
  toolName: string | undefined,
) => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (key.toLowerCase() !== "content-length" && value !== undefined) headers.set(key, value);
  }
  // external: a 2026-07-28 tools/call whose Mcp-Name differs from params.name is refused with -32020, https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md#server-validation
  if (toolName !== undefined) headers.set("mcp-name", toolName);
  const url = request.originalUrl.startsWith("http")
    ? request.originalUrl
    : new URL(request.url, "http://mcp.internal").toString();
  return HttpServerRequest.fromWeb(
    new Request(url, { method: request.method, headers, body }),
  ).modify({
    url: request.url,
    remoteAddress: request.remoteAddress,
    peerAddress: request.peerAddress,
    ...(request.protocol === undefined ? {} : { protocol: request.protocol }),
  });
};

const observeExecution =
  (name: "mcp.execute" | "mcp.call" | "mcp.resume") =>
  <A extends McpExecutionResult, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      yield* Effect.annotateCurrentSpan("executor.attempt.id", crypto.randomUUID());
      return yield* work.pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan(
              "executor.duration_ms",
              Math.max(0, (yield* Clock.currentTimeMillis) - started),
            );
            if (Exit.isFailure(exit)) {
              yield* Effect.annotateCurrentSpan(
                "executor.outcome",
                Cause.hasInterruptsOnly(exit.cause) ? "cancelled" : "failed",
              );
              return;
            }
            const result: McpExecutionResult = exit.value;
            yield* Match.value(result).pipe(
              Match.when({ status: "completed" }, ({ execution }) =>
                Effect.annotateCurrentSpan({
                  "executor.outcome": execution.ok ? "completed" : "failed",
                  "executor.tool_call.count": execution.toolCalls.length,
                  "executor.tool_call.succeeded": execution.toolCalls.filter(
                    ({ outcome }) => outcome === "success",
                  ).length,
                  ...(execution.ok ? {} : { "error.type": execution.error.kind }),
                }),
              ),
              Match.when({ status: "approval-required" }, () =>
                Effect.annotateCurrentSpan("executor.outcome", "pending"),
              ),
              Match.when({ status: "input-required" }, () =>
                Effect.annotateCurrentSpan("executor.outcome", "pending"),
              ),
              Match.when({ status: "capacity-exceeded" }, () =>
                Effect.annotateCurrentSpan({
                  "executor.outcome": "failed",
                  "error.type": "CapacityExceeded",
                }),
              ),
              Match.when({ status: "unavailable" }, ({ reason }) =>
                Effect.annotateCurrentSpan({
                  "executor.outcome": "failed",
                  "error.type": "ContinuationUnavailable",
                  "executor.resume.unavailable_reason": reason,
                }),
              ),
              Match.when({ status: "busy" }, () =>
                Effect.annotateCurrentSpan("executor.outcome", "busy"),
              ),
              Match.exhaustive,
            );
          }),
        ),
      );
    }).pipe(withOperationSpan(name));

const protocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
] as const;
const nativeProtocols = [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18] as const;

const callerIdentity = (product: string, mode: Exclude<ElicitationMode, "browser">) =>
  JSON.stringify([product, mode]);
const browserSessionSuffix = (session: string) => `,"browser",${JSON.stringify(session)}]`;
const browserIdentity = (product: string, session: string) =>
  JSON.stringify([product, "browser", session]);

const withSseHeartbeat = (response: HttpServerResponse.HttpServerResponse) => {
  const body = response.body;
  const contentType = response.headers["content-type"];
  if (
    !(body instanceof HttpBody.Stream) ||
    contentType?.split(";")[0]?.trim() !== "text/event-stream"
  )
    return response;
  const comment = new TextEncoder().encode(": keep-alive\n\n");
  const heartbeat = Stream.tick("5 seconds").pipe(
    Stream.drop(1),
    Stream.map(() => comment),
  );
  return HttpServerResponse.setBody(
    response,
    HttpBody.stream(Stream.merge(body.stream, heartbeat, { haltStrategy: "left" }), contentType),
  );
};

const withLink = (
  result: McpExecutionResult,
  sessionId: string,
  delivery: BrowserDelivery,
): Effect.Effect<BrowserExecutionResult> =>
  result.status === "approval-required" || result.status === "input-required"
    ? delivery
        .url({ sessionId, requestId: result.requestId })
        .pipe(Effect.map((approvalUrl) => ({ ...result, approvalUrl })))
    : Effect.succeed(result);

export const makeMcp = (options: McpOptions) =>
  Effect.gen(function* () {
    const toolModeOf = options.toolMode ?? Effect.succeed(defaultToolMode);
    const executions = yield* makeExecutions(
      options.limits,
      options.beforeExecute,
      options.interactions,
    );
    const handler = (mode: ElicitationMode) =>
      Effect.gen(function* () {
        const delivery = options.browser;
        if (mode === "browser" && delivery === undefined)
          return Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { error: "Browser approval is unavailable on this host." },
              { status: 400 },
            ),
          );
        const served = mode === "native" ? nativeProtocols : protocols;
        const caller = Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const product = yield* options.caller;
          const sessionId = request.headers["mcp-session-id"] ?? "stateless";
          return {
            id:
              mode === "browser"
                ? browserIdentity(product, sessionId)
                : callerIdentity(product, mode),
            sessionId,
          };
        });
        const skill = (params: unknown) =>
          decodeSkillsInput(params).pipe(
            Effect.flatMap((input) =>
              skills(input, options.backend).pipe(
                Effect.tap((result) =>
                  "content" in result ? options.annotateSkillRead(result) : Effect.void,
                ),
                withOperationSpan("mcp.skills", {
                  attributes: {
                    "executor.skill.operation": input.name === undefined ? "list" : "read",
                  },
                }),
              ),
            ),
          );
        const approval = mode === "automatic" ? "client" : mode === "browser" ? "executor" : "ask";
        const search = (input: Parameters<typeof searchCatalog>[1]) =>
          searchCatalog(options.backend, input).pipe(withOperationSpan("mcp.search"));
        const describe = (input: Parameters<typeof describeCatalog>[1]) =>
          describeCatalog(options.backend, input).pipe(withOperationSpan("mcp.describe"));
        const nativeCall = (path: string, input: Schema.Json) =>
          caller.pipe(
            Effect.flatMap(({ id, sessionId }) => {
              const program = callTools({ calls: { path, input } });
              if (mode === "native")
                return executeNative(executions, id, options.backend, program, "client", "app");
              const run = executions.execute(
                id,
                options.backend,
                program,
                "result",
                approval,
                "call",
                "app",
              );
              return mode === "browser" && delivery !== undefined
                ? Effect.flatMap(run, (result) => withLink(result, sessionId, delivery))
                : run;
            }),
            observeExecution("mcp.call"),
          );
        const callNative = (input: typeof CallInput.Type) =>
          caller.pipe(
            Effect.flatMap(({ id }) =>
              executeNative(executions, id, options.backend, callTools(input), "client"),
            ),
            observeExecution("mcp.call"),
          );
        const callPlain = (input: typeof CallInput.Type) =>
          caller.pipe(
            Effect.flatMap(({ id }) =>
              executions.execute(
                id,
                options.backend,
                callTools(input),
                "result",
                approval,
                "path" in input.calls ? "call" : "calls",
              ),
            ),
            observeExecution("mcp.call"),
          );
        const callLinked = (delivery: BrowserDelivery) => (input: typeof CallInput.Type) =>
          caller.pipe(
            Effect.flatMap(({ id, sessionId }) =>
              executions
                .execute(
                  id,
                  options.backend,
                  callTools(input),
                  "result",
                  approval,
                  "path" in input.calls ? "call" : "calls",
                )
                .pipe(Effect.flatMap((result) => withLink(result, sessionId, delivery))),
            ),
            observeExecution("mcp.call"),
          );
        const call =
          mode === "native"
            ? callNative
            : mode === "browser" && delivery !== undefined
              ? callLinked(delivery)
              : callPlain;
        const dispatch: SurfaceDispatch = (resolved, input) => {
          if (resolved.kind === "direct")
            return call({
              calls: { path: operationPath(resolved.app.slug, resolved.tool), input },
            });
          const operation = input["operation"];
          if (operation === undefined || operation === null)
            return search({ namespace: resolved.app.slug });
          if (typeof operation !== "string" || operation === "")
            return Effect.fail(
              new ExecutionRejected({
                message: "operation must be one of the app's tool names, or omitted to list tools.",
              }),
            );
          return call({
            calls: {
              path: operationPath(resolved.app.slug, operation),
              input: input["input"] ?? {},
            },
          });
        };
        const native = options.backend.nativeApps;
        const nativeRegistration: {
          current: Effect.Effect<void>;
          known: {
            readonly tool: (name: string) => boolean;
            readonly page: (uri: string) => boolean;
          };
        } = { current: Effect.void, known: { tool: () => false, page: () => false } };
        const catalogPreparation: {
          current: (
            method: string,
            params: Readonly<Record<string, unknown>>,
          ) => Effect.Effect<CatalogListing | undefined>;
        } = { current: () => Effect.succeed(undefined) };
        const nativeLayer =
          native === undefined
            ? Layer.empty
            : Layer.effectDiscard(
                Effect.gen(function* () {
                  const made = yield* makeNativeApps({ native, call: nativeCall });
                  nativeRegistration.current = made.register;
                  nativeRegistration.known = made.known;
                  const catalog = yield* makeNativeCatalog(native);
                  catalogPreparation.current = catalog.prepare;
                }),
              );
        const toolkit =
          mode === "native"
            ? McpServer.toolkit(NativeMcpToolkit).pipe(
                Layer.provide(
                  NativeMcpToolkit.toLayer({
                    execute: ({ code }) =>
                      caller.pipe(
                        Effect.flatMap(({ id }) =>
                          executeNative(executions, id, options.backend, executeProgram(code)),
                        ),
                        observeExecution("mcp.execute"),
                      ),
                    call: callNative,
                    search,
                    describe,
                    skills: skill,
                  }),
                ),
              )
            : mode === "browser" && delivery !== undefined
              ? McpServer.toolkit(BrowserMcpToolkit).pipe(
                  Layer.provide(
                    BrowserMcpToolkit.toLayer({
                      execute: ({ code }) =>
                        caller.pipe(
                          Effect.flatMap(({ id, sessionId }) =>
                            executions
                              .execute(
                                id,
                                options.backend,
                                executeProgram(code),
                                "result",
                                approval,
                              )
                              .pipe(
                                Effect.flatMap((result) => withLink(result, sessionId, delivery)),
                              ),
                          ),
                          observeExecution("mcp.execute"),
                        ),
                      call: callLinked(delivery),
                      search,
                      describe,
                      resume: ({ requestId }) =>
                        caller.pipe(
                          Effect.flatMap(({ id, sessionId }) =>
                            Effect.gen(function* () {
                              const response = yield* executions.browserAnswer(
                                id,
                                requestId,
                                delivery.pollMs ?? 25_000,
                              );
                              if (response !== undefined)
                                return yield* executions
                                  .resume(id, options.backend, { requestId, response })
                                  .pipe(
                                    Effect.flatMap((result) =>
                                      withLink(result, sessionId, delivery),
                                    ),
                                  );
                              const pending = yield* executions.pendingInteraction(id, requestId);
                              return yield* pending === undefined
                                ? executions.unavailable(id, requestId)
                                : withLink(pending, sessionId, delivery);
                            }),
                          ),
                          observeExecution("mcp.resume"),
                        ),
                      skills: skill,
                    }),
                  ),
                )
              : McpServer.toolkit(McpToolkit).pipe(
                  Layer.provide(
                    McpToolkit.toLayer({
                      execute: ({ code }) =>
                        caller.pipe(
                          Effect.flatMap(({ id }) =>
                            executions.execute(
                              id,
                              options.backend,
                              executeProgram(code),
                              "result",
                              approval,
                            ),
                          ),
                          observeExecution("mcp.execute"),
                        ),
                      call: callPlain,
                      search,
                      describe,
                      resume: (input) =>
                        caller.pipe(
                          Effect.flatMap(({ id }) => executions.resume(id, options.backend, input)),
                          observeExecution("mcp.resume"),
                        ),
                      skills: skill,
                    }),
                  ),
                );
        const answer = yield* Layer.mergeAll(
          toolkit.pipe(Layer.provide(surfaceProbe.layer)),
          surfaceLayer(dispatch),
          McpServer.events(eventsHandler(options.backend)),
          McpServer.skillCatalog(skillCatalog(options.backend)),
          nativeLayer,
        ).pipe(
          Layer.provide(
            McpServer.layerHttp({
              name: "Executor",
              version: "0.1.0",
              instructions: options.instructions,
              path: "/mcp",
              protocols: served,
              sessions: options.sessions?.(mode),
              maxSessions: options.maxSessions,
              ...(mode === "browser" && options.maxSessions !== undefined
                ? {
                    heldSession: (session: string) => {
                      const named = browserSessionSuffix(session);
                      return executions.holds((caller) => caller.endsWith(named));
                    },
                  }
                : {}),
            }),
          ),
          HttpRouter.toHttpEffect,
          Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap),
          Effect.orDie,
        );
        return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
          Effect.gen(function* () {
            if (request.method !== "POST") return yield* answer;
            const body = yield* Effect.orElseSucceed(request.text, () => "");
            const parsed = parseRequestBody(body);
            if (
              native !== undefined &&
              registersNative(body, parsed?.entries, nativeRegistration.known)
            )
              yield* nativeRegistration.current;
            const state: SurfaceRequest = {
              toolMode: yield* toolModeOf,
              clientName: parsed?.entries
                .map((entry) => clientNameOf(entry.params))
                .find((name) => name !== undefined),
              calls: new Map(),
              hiddenNames: new Map(),
            };
            const surfaced = Effect.provideService(answer, CurrentSurfaceRequest, state);
            if (parsed === undefined) return yield* surfaced;
            const single = !parsed.batch ? parsed.entries[0] : undefined;
            const listing =
              single === undefined
                ? undefined
                : yield* catalogPreparation.current(single.method, single.params ?? {});
            const respondWith = (nextRequest: HttpServerRequest.HttpServerRequest | undefined) => {
              const base =
                listing === undefined
                  ? surfaced
                  : Effect.provideService(surfaced, CurrentCatalogListing, listing);
              return nextRequest === undefined
                ? base
                : Effect.provideService(base, HttpServerRequest.HttpServerRequest, nextRequest);
            };
            let rewrittenBody: unknown = parsed.raw;
            let bodyChanged = false;
            let callRenamed = false;
            const listCursors = new Map<JsonRpcId, DirectCursor>();
            const rewriteListItem = (item: Readonly<Record<string, unknown>>) => {
              const params = item["params"];
              const id = item["id"];
              if (
                state.toolMode !== "all-tools" ||
                !Predicate.isReadonlyObject(params) ||
                (typeof id !== "string" && typeof id !== "number")
              )
                return item;
              const cursor = decodeDirectCursor(params["cursor"]);
              if (cursor === undefined) return item;
              listCursors.set(id, cursor);
              bodyChanged = true;
              const { cursor: _, ...rest } = params;
              return { ...item, params: rest };
            };
            const rewriteItem = (item: unknown) =>
              Effect.gen(function* () {
                if (!Predicate.isReadonlyObject(item)) return item;
                if (item["method"] === "tools/list") return rewriteListItem(item);
                if (item["method"] !== "tools/call") return item;
                const params = item["params"];
                if (!Predicate.isReadonlyObject(params)) return item;
                const resolved = yield* resolveSurfaceCall(
                  options.backend,
                  params["name"],
                  state.toolMode,
                );
                if (resolved === undefined) return item;
                const key = String(state.calls.size);
                state.calls.set(key, resolved);
                const id = item["id"];
                if (typeof id === "string" || typeof id === "number")
                  state.hiddenNames.set(id, resolved.name);
                bodyChanged = true;
                callRenamed = true;
                return {
                  ...item,
                  params: {
                    ...params,
                    name: internalSurfaceTool,
                    arguments: {
                      call: key,
                      input: Predicate.isReadonlyObject(params["arguments"])
                        ? params["arguments"]
                        : {},
                    },
                  },
                };
              });
            if (state.toolMode !== "legacy") {
              if (parsed.batch && Array.isArray(parsed.raw))
                rewrittenBody = yield* Effect.forEach(parsed.raw, rewriteItem);
              else rewrittenBody = yield* rewriteItem(parsed.raw);
            }
            const nextRequest = bodyChanged
              ? withJsonBody(
                  request,
                  JSON.stringify(rewrittenBody),
                  callRenamed && !parsed.batch ? internalSurfaceTool : undefined,
                )
              : undefined;
            const discoverIds =
              state.toolMode === "legacy"
                ? []
                : parsed.entries.flatMap((entry) =>
                    entry.id !== undefined &&
                    (entry.method === "initialize" || entry.method === "server/discover")
                      ? [entry.id]
                      : [],
                  );
            const listIds =
              state.toolMode === "legacy"
                ? []
                : parsed.entries.flatMap((entry) =>
                    entry.id !== undefined && entry.method === "tools/list" ? [entry.id] : [],
                  );
            const instructions =
              discoverIds.length === 0
                ? undefined
                : yield* surfaceInstructions(options.backend, state);
            const response = yield* respondWith(nextRequest);
            const legacy2025 = request.headers["mcp-protocol-version"] === "2025-03-26";
            const rewriters = new Map<JsonRpcId, ResultRewriter>();
            if (instructions !== undefined)
              for (const id of discoverIds)
                rewriters.set(id, (result) => ({ ...result, instructions }));
            if (response.status < 400)
              for (const id of listIds) {
                const cursor = listCursors.get(id);
                const relist = yield* surfaceListing(options.backend, state, legacy2025, cursor);
                if (relist !== undefined) rewriters.set(id, relist);
                else if (cursor !== undefined)
                  rewriters.set(id, (result) => {
                    const { nextCursor: _, ...rest } = result;
                    return { ...rest, tools: [] };
                  });
              }
            return yield* rewriteResponse(response, rewriters, state.hiddenNames).pipe(
              Effect.orElseSucceed(() => response),
            );
          }),
        );
      }).pipe(
        Effect.updateContext((context: Context.Context<Scope.Scope>) =>
          Context.omit(Tracer.ParentSpan)(context),
        ),
      );
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof handler>>>();
    const onFirstUse = (mode: ElicitationMode) =>
      Effect.cached(
        handler(mode).pipe(
          Effect.updateContext<never, Effect.Services<ReturnType<typeof handler>>>(() => context),
          Effect.uninterruptible,
        ),
      ).pipe(Effect.map(Effect.flatten));
    const partitioned = new Map<string, Effect.Success<ReturnType<typeof onFirstUse>>>();
    const model = yield* onFirstUse("model"),
      native = yield* onFirstUse("native"),
      browser = yield* onFirstUse("browser"),
      automatic = yield* onFirstUse("automatic");
    const http = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
      const url = new URL(request.url, "http://mcp.internal");
      const partition = options.partition;
      return toolModeOf.pipe(
        Effect.flatMap((mode) => Effect.annotateCurrentSpan("executor.mcp.tool_mode", mode)),
        Effect.andThen(options.mode),
        Effect.flatMap((mode) =>
          partition === undefined
            ? Match.value(mode).pipe(
                Match.when("model", () => model),
                Match.when("native", () => native),
                Match.when("browser", () => browser),
                Match.when("automatic", () => automatic),
                Match.exhaustive,
              )
            : Effect.flatMap(partition, (key) => {
                const named = JSON.stringify([mode, key]);
                const known = partitioned.get(named);
                if (known !== undefined) return known;
                return Effect.flatMap(onFirstUse(mode), (made) => {
                  const kept = partitioned.get(named) ?? made;
                  partitioned.set(named, kept);
                  return kept;
                });
              }),
        ),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          request.modify({ url: `/mcp${url.search}` }),
        ),
      );
    }).pipe(Effect.map(withSseHeartbeat));
    const approvals: BrowserApprovals = {
      get: (product, address) =>
        executions.browserView(browserIdentity(product, address.sessionId), address.requestId),
      answer: (product, address, response) =>
        executions.answerInBrowser(
          browserIdentity(product, address.sessionId),
          address.requestId,
          response,
        ),
    };
    return { http, approvals, programs: executions.live };
  });

export const mcp = (options: McpOptions) =>
  Layer.unwrap(makeMcp(options).pipe(Effect.map(({ http }) => HttpRouter.add("*", "/mcp", http))));

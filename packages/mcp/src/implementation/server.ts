import { isBodyTooLarge, mcpRequestTooLarge } from "@executor-js/utils/request-body";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Result,
  Schema,
  Semaphore,
  Tracer,
  type Scope,
} from "effect";
import { Hex } from "effect/encoding";
import { openingWhileQuiet, withKeepAlive } from "./keep-alive.ts";
import { writtenInPieces } from "./large-replies.ts";
import { holdingUntilSent } from "./result-turns.ts";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { CurrentCallerSession, type McpBackend } from "../contracts/backend.ts";
import type { ElicitationMode } from "../contracts/elicitation.ts";
import { defaultToolMode } from "../contracts/tool-mode.ts";
import {
  McpToolkit,
  NativeMcpToolkit,
  BrowserMcpToolkit,
  type McpOptions,
} from "../contracts/tools.ts";
import { browserResumeHint, type BrowserExecutionResult } from "../contracts/browser-tools.ts";
import type { BrowserApprovals, BrowserDelivery } from "../contracts/browser.ts";
import {
  ExecutionRejected,
  type CallInput,
  type McpExecutionResult,
  resumeResponseMissing,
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
import {
  CurrentSurfaceRequest,
  describeIndexed,
  surfaceInstructions,
  surfaceSource,
  type SurfaceDispatch,
} from "./surface-tools.ts";
import {
  operationPath,
  routerPage,
  surfaceApps,
  surfaceLimits,
  withChosenAccount,
} from "./tool-surface.ts";

interface RequestEntry {
  readonly id?: unknown;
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
  id: Schema.optional(Schema.Unknown),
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
    return { batch: true as const, entries };
  }
  const parsed = decodeEntry(raw);
  return Option.isNone(parsed) ? undefined : { batch: false as const, entries: [parsed.value] };
};

const singleReadText = (request: HttpServerRequest.HttpServerRequest, body: string) => {
  let held: string | undefined = body;
  return Object.create(request, {
    text: {
      get: () =>
        Effect.suspend(() => {
          const text = held;
          held = undefined;
          return text === undefined
            ? Effect.die(new Error("The MCP request body was already read"))
            : Effect.succeed(text);
        }),
    },
  }) as HttpServerRequest.HttpServerRequest;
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
const eventsMethods = new Set(["events/list", "events/subscribe", "events/unsubscribe"]);
const answersEventsApart = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["mcp-protocol-version"] === "2026-07-28" &&
  eventsMethods.has(request.headers["mcp-method"] ?? "");

const callerIdentity = (product: string, mode: Exclude<ElicitationMode, "browser">) =>
  JSON.stringify([product, mode]);
const browserSessionSuffix = (session: string) => `,"browser",${JSON.stringify(session)}]`;
const browserIdentity = (product: string, session: string) =>
  JSON.stringify([product, "browser", session]);

const callerSessionOf = (caller: string, session: string | undefined) =>
  Effect.map(
    Effect.promise(() =>
      crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([caller, session ?? null])),
      ),
    ),
    (digest) => Hex.encode(new Uint8Array(digest)),
  );

const inCallerSession = (backend: McpBackend<Error>): McpBackend<Error> => {
  const named = <A, E, R>(
    call: (options: { readonly callerSession?: string }) => Effect.Effect<A, E, R>,
  ) =>
    Effect.flatMap(CurrentCallerSession, (callerSession) =>
      call(callerSession === undefined ? {} : { callerSession }),
    );
  const resumeLostQuestion = backend.resumeLostQuestion;
  return {
    ...backend,
    callTool: (input, options) =>
      named((session) => backend.callTool(input, { ...options, ...session })),
    resumeInvocation: (request, response, options) =>
      named((session) => backend.resumeInvocation(request, response, { ...options, ...session })),
    ...(resumeLostQuestion === undefined
      ? {}
      : {
          resumeLostQuestion: (caller, requestId) =>
            Effect.map(resumeLostQuestion(caller, requestId), (lost) =>
              lost?.status === "call"
                ? {
                    ...lost,
                    answer: (response, options) =>
                      named((session) => lost.answer(response, { ...options, ...session })),
                  }
                : lost,
            ),
        }),
  };
};

const withLink = (
  result: McpExecutionResult,
  sessionId: string,
  delivery: BrowserDelivery,
): Effect.Effect<BrowserExecutionResult> =>
  result.status === "approval-required" || result.status === "input-required"
    ? delivery
        .url({ sessionId, requestId: result.requestId })
        .pipe(Effect.map((approvalUrl) => ({ ...result, approvalUrl, next: browserResumeHint })))
    : Effect.succeed(result);

export const makeMcp = (options: McpOptions) =>
  serveMcp({ ...options, backend: inCallerSession(options.backend) });

const serveMcp = (options: McpOptions) =>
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
                    "executor.skill.operation":
                      input.name === undefined && input.file === undefined ? "list" : "read",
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
            return Effect.flatMap(routerPage(resolved.app.slug, input), search);
          if (typeof operation !== "string" || operation === "")
            return Effect.fail(
              new ExecutionRejected({
                message: "operation must be one of the app's tool names, or omitted to list tools.",
              }),
            );
          return withChosenAccount(options.backend, resolved.app.id, operation, input).pipe(
            Effect.flatMap((chosen) =>
              call({
                calls: {
                  path: operationPath(resolved.app.slug, operation),
                  input: chosen as Schema.Json,
                },
              }),
            ),
          );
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
        const indexed = { search: describeIndexed, call: describeIndexed };
        const toolkit =
          mode === "native"
            ? McpServer.toolkit(NativeMcpToolkit, { describe: indexed }).pipe(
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
              ? McpServer.toolkit(BrowserMcpToolkit, { describe: indexed }).pipe(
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
                                  .resume(id, options.backend, { requestId, response }, approval)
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
              : McpServer.toolkit(McpToolkit, { describe: indexed }).pipe(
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
                      resume: ({ requestId, response }) =>
                        caller.pipe(
                          Effect.flatMap(({ id }) =>
                            Effect.gen(function* () {
                              if (response === undefined)
                                return yield* new ExecutionRejected({
                                  message: resumeResponseMissing,
                                });
                              return yield* executions.resume(
                                id,
                                options.backend,
                                { requestId, response },
                                approval,
                              );
                            }),
                          ),
                          observeExecution("mcp.resume"),
                        ),
                      skills: skill,
                    }),
                  ),
                );
        const answer = yield* Layer.mergeAll(
          toolkit,
          surfaceSource(options.backend, dispatch),
          McpServer.events(eventsHandler(options.backend)),
          McpServer.skillCatalog(
            skillCatalog(options.backend, options.caller, options.permissions),
          ),
          nativeLayer,
        ).pipe(
          Layer.provide(
            McpServer.layerHttp({
              name: "Executor",
              version: "0.1.0",
              instructions: options.instructions,
              requestInstructions: surfaceInstructions(options.backend),
              path: "/mcp",
              subscriptionCommentEvery: "10 minutes",
              protocols: served,
              sessions: options.sessions?.(mode),
              ...(options.maxSessions === undefined
                ? { maxSessions: "unbounded" as const }
                : { maxSessions: options.maxSessions, sessionOverflow: "refuse" as const }),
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
            const reads = yield* Semaphore.make(surfaceLimits.detailConcurrency);
            const read = reads.withPermits(1);
            const toolMode = yield* toolModeOf;
            const apps = yield* Effect.cached(read(surfaceApps(options.backend)));
            const surfaced = Effect.provideService(answer, CurrentSurfaceRequest, {
              toolMode,
              apps,
              read,
            });
            if (request.method !== "POST") return yield* surfaced;
            const prepared = yield* Effect.result(request.modify({}).text).pipe(
              Effect.flatMap((sent) =>
                Effect.gen(function* () {
                  if (Result.isFailure(sent) && isBodyTooLarge(sent.failure)) return undefined;
                  const body = Result.getOrElse(sent, () => "");
                  const parsed = parseRequestBody(body);
                  const single = parsed?.batch === false ? parsed.entries[0] : undefined;
                  if (
                    native !== undefined &&
                    registersNative(body, parsed?.entries, nativeRegistration.known)
                  )
                    yield* toolMode !== "legacy" && single?.method === "tools/list"
                      ? Effect.interruptible(
                          Effect.all([nativeRegistration.current, Effect.exit(apps)], {
                            concurrency: 2,
                            discard: true,
                          }),
                        )
                      : nativeRegistration.current;
                  const listing =
                    single === undefined
                      ? undefined
                      : yield* catalogPreparation.current(single.method, single.params ?? {});
                  return {
                    listing,
                    request: singleReadText(request, body),
                    callsTool: parsed?.entries.some(({ method }) => method === "tools/call"),
                    ids: (parsed?.entries ?? [])
                      .map(({ id }) => id)
                      .filter((id) => typeof id === "string" || typeof id === "number"),
                  };
                }),
              ),
            );
            if (prepared === undefined) return mcpRequestTooLarge();
            const served = Effect.provideService(
              surfaced,
              HttpServerRequest.HttpServerRequest,
              prepared.request,
            );
            const inPiecesFrom = options.limits.results?.inPiecesFrom;
            const answered = prepared.callsTool
              ? openingWhileQuiet(
                  inPiecesFrom === undefined ? served : writtenInPieces(served, inPiecesFrom),
                  prepared.ids,
                )
              : served;
            return yield* prepared.listing === undefined
              ? answered
              : Effect.provideService(answered, CurrentCatalogListing, prepared.listing);
          }).pipe(
            Effect.provideServiceEffect(
              CurrentCallerSession,
              Effect.flatMap(options.caller, (caller) =>
                callerSessionOf(caller, request.headers["mcp-session-id"]),
              ),
            ),
          ),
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
        Effect.map((mode) =>
          mode === "native" && answersEventsApart(request) ? ("automatic" as const) : mode,
        ),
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
    }).pipe(
      Effect.map(options.limits.keepsAlive === false ? (response) => response : withKeepAlive),
      holdingUntilSent,
    );
    const approvals: BrowserApprovals = {
      pending: (product) => {
        const prefix = browserIdentity(product, "").slice(0, -2);
        return executions.browserPending((caller) => caller.startsWith(prefix)).pipe(
          Effect.map((open) =>
            open.map(({ caller, request }) => ({
              sessionId: String((JSON.parse(caller) as ReadonlyArray<unknown>)[2]),
              request,
            })),
          ),
        );
      },
      get: (product, address) =>
        executions.browserView(browserIdentity(product, address.sessionId), address.requestId),
      askedAccounts: (product, address) =>
        executions.askedAccounts(browserIdentity(product, address.sessionId), address.requestId),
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

import {
  CallStateCache,
  type CallState,
  ConcurrentStatements,
  SharedCallReads,
  SharedListReads,
  callLine,
  makeSharedReads,
  SlugHintCache,
  type SlugHint,
  StatementBatch,
  CurrentUserId,
  type McpAuthentication,
  authenticatedMcp,
  browserMcpRequest,
  hostedMcpApproval,
  dispatchHostedMcp,
  makeHostedMcp,
  type McpAccess,
  mcpSessionKey,
  rememberedMcp,
} from "@executor-js/hosted-server";
import { PgPool } from "@effect/sql-pg";
import { CacheHintBook, makeCacheHintBook } from "@executor-js/sdk/core";
import {
  defaultMcpLimits,
  ExplainLostAnswer,
  heldByPrograms,
  runningCalls,
  runningPrograms,
  unfinishedResultBytes,
  type ResultLimits,
} from "@executor-js/mcp";
import type { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as PgConnection from "@effect/sql-pg/PgConnection";
import { Clock, Effect, Option, type Layer, type Scope } from "effect";
import { HttpEffect, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { cloudSentry } from "../implementation/error-reporting.ts";
import { mcpMethodHeader, mcpToolHeader } from "../implementation/mcp-request-method.ts";
import { legacyToolkitHeader } from "../implementation/v1-legacy-mcp.ts";
import {
  type McpSessionKeys,
  mcpSessionNotFound,
  parseMcpSessionId,
  sessionOrganizationHeader,
  signMcpSessionId,
} from "../implementation/mcp-session-id.ts";
import { isolateTelemetryFlushes } from "@executor-js/telemetry/isolate";
import { makeAnswer } from "../implementation/mcp-session-timing.ts";
import { makeMcpFirstUse } from "../implementation/mcp-first-use.ts";
import { explainLostAnswer, labelRestart } from "../implementation/mcp-forward.ts";
import { keepAliveUnlessGatewayDoes } from "../implementation/mcp-keep-alive.ts";
import { isListing, makeListingQueue } from "../implementation/mcp-listing-queue.ts";
import { holdPrograms } from "../implementation/mcp-program-hold.ts";
import { mcpOpenStreams } from "../implementation/mcp-request-method.ts";
import {
  observeMcpStream,
  openSessionStreams,
} from "../implementation/mcp-stream-observability.ts";
import { cloudAnalytics } from "../implementation/product-analytics.ts";
import type { cloudServingProduct } from "./serving-product.ts";
import { isolateDeclarations } from "./isolate-memory.ts";
import { repliesInPieces } from "./large-replies-binding.ts";
import { cloudDatabaseConnection } from "./database.ts";
import { coloOf } from "./colo.ts";
import { cloudObjectDatabase, ObjectDatabase, objectConnectionLimit } from "./object-database.ts";
import { ObjectRequests, objectRequest } from "./served-request.ts";
import { mcpInteractionStore } from "./mcp-interaction-store.ts";
import { mcpSessionStore } from "./mcp-session-store.ts";
import { mcpAppsHost } from "./product-services.ts";

const sessionResults: ResultLimits = {
  singleBytes: 32_000_000,
  memoryBytes: 128_000_000,
  copiesWhileAnswering: 3,
  turns: {
    runningBytes: 48_000_000,
    copiesWhileArriving: 3,
    answeringBytes: 24_000_000,
    waitMillis: 30_000,
    firstMillis: 10_000,
    guessMillis: 5_000,
    longestMillis: 60_000,
    restMillisPerMegabyte: 150,
  },
};
const accessHintLimit = 256;
const hintText = new TextEncoder();

const accessHintKey = (request: HttpServerRequest.HttpServerRequest) => {
  const authorization = request.headers.authorization;
  if (authorization === undefined || request.headers[legacyToolkitHeader] !== undefined)
    return Effect.succeed(undefined);
  const url = new URL(request.url, "https://mcp.internal");
  const named = [
    authorization,
    url.pathname,
    url.search,
    request.headers["x-executor-organization"] ?? "",
  ].join("\0");
  return Effect.promise(() => crypto.subtle.digest("SHA-256", hintText.encode(named))).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );
};

const bindingRefused = () =>
  HttpServerResponse.setHeader(mcpSessionNotFound(), "x-executor-mcp-binding", "refused");

export interface McpSessionServices {
  readonly executor: Effect.Success<ReturnType<typeof cloudServingProduct>>;
  readonly identity: Layer.Layer<McpAuthentication>;
  readonly keys: Effect.Effect<McpSessionKeys>;
  readonly idFromName: Effect.Effect<(name: string) => { equals(other: unknown): boolean }>;
  readonly placement: {
    readonly twin: boolean;
    readonly serves: (organization: string) => boolean;
  };
}

export const makeMcpSession = Effect.fn(function* ({
  executor,
  identity,
  keys,
  idFromName,
  placement,
}: McpSessionServices) {
  const reportErrors = yield* cloudSentry;
  const analytics = yield* cloudAnalytics;
  const objectDatabase = yield* cloudObjectDatabase(cloudDatabaseConnection);
  const environment = yield* Cloudflare.WorkerEnvironment;
  return Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    const colo = () =>
      coloOf((lookup) => state.raw.waitUntil(Effect.runPromise(lookup)), environment);
    const database = yield* objectDatabase(() => handler.programs());
    const activation = yield* Effect.sync(() => crypto.randomUUID());
    const answer = makeAnswer(() => {
      const kept = isolateDeclarations.usage();
      const held = heldByPrograms();
      return {
        "executor.mcp.isolate.programs": runningPrograms(),
        "executor.mcp.isolate.calls": runningCalls(),
        "executor.mcp.isolate.result_bytes": unfinishedResultBytes(),
        "executor.mcp.isolate.held_bytes": held.alive,
        "executor.mcp.isolate.held_text_bytes": held.text,
        "executor.mcp.isolate.kept_entries": kept.entries,
        "executor.mcp.isolate.kept_bytes": kept.bytes,
        "executor.telemetry.isolate.flushes": isolateTelemetryFlushes(),
        ...mcpOpenStreams(openSessionStreams()),
      };
    });
    const listing = makeListingQueue();
    const listReads = makeSharedReads();
    const callReads = makeSharedReads(callLine(objectConnectionLimit));
    const callState = new Map<string, CallState>();
    const slugHints = new Map<string, SlugHint>();
    const accessHints = new Map<string, McpAccess>();
    const cacheHints = makeCacheHintBook();
    const clock = yield* Clock.Clock;
    const firstUse = makeMcpFirstUse(state.storage);
    const stored = mcpSessionStore(state.storage);
    const handler = yield* makeHostedMcp(
      mcpAppsHost,
      undefined,
      {
        ...defaultMcpLimits,
        results: { ...sessionResults, ...repliesInPieces(environment) },
        keepsAlive: false,
      },
      stored.sessions,
      mcpInteractionStore(state.storage.kv, () => clock.currentTimeMillisUnsafe()),
    ).pipe(Effect.provide(HttpServer.layerServices));
    const hold = holdPrograms(state.storage, handler.programs);
    const objectId = state.id.toString();
    const requests = new ObjectRequests();
    const binds = (named: Effect.Success<typeof idFromName>, access: McpAccess) =>
      placement.serves(access.access.organization) && named(mcpSessionKey(access)).equals(state.id);
    const bound = <E, R>(
      access: McpAccess,
      work: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    ) =>
      Effect.flatMap(idFromName, (named) =>
        !placement.serves(access.access.organization)
          ? Effect.annotateCurrentSpan(
              "executor.mcp.session_binding",
              placement.twin ? "not-named" : "named-elsewhere",
            ).pipe(Effect.as(bindingRefused()))
          : named(mcpSessionKey(access)).equals(state.id)
            ? work.pipe(
                Effect.map(
                  HttpServerResponse.setHeaders({
                    [sessionOrganizationHeader]: access.access.organization,
                  }),
                ),
              )
            : Effect.annotateCurrentSpan("executor.mcp.session_binding", "refused").pipe(
                Effect.as(bindingRefused()),
              ),
      );
    const browser = browserMcpRequest((access, address) =>
      bound(
        access,
        hostedMcpApproval(handler.approvals, access, address).pipe(
          Effect.provideService(CurrentUserId, access.userId),
        ),
      ),
    ).pipe(
      Effect.provide(executor),
      Effect.provide(identity),
      Effect.provide(HttpServer.layerServices),
    );
    const inUse = Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ headers }) => {
      const sessionId = headers["mcp-session-id"];
      return sessionId === undefined ? Effect.void : stored.inUse(sessionId);
    });
    const serve = (access: McpAccess, address: Parameters<typeof dispatchHostedMcp>[1]) =>
      bound(
        access,
        Effect.andThen(
          inUse,
          firstUse(access, dispatchHostedMcp(access, address, handler.http, mcpAppsHost)),
        ).pipe(
          Effect.provideService(CurrentUserId, access.userId),
          Effect.provideService(ConcurrentStatements, { group: PgPool.grouped }),
          Effect.provideService(StatementBatch, (leaves, { outside }) =>
            PgPool.held(
              PgConnection.pipelined(leaves, {
                outside,
                begin: "ISOLATION LEVEL REPEATABLE READ READ ONLY",
              }),
            ),
          ),
          Effect.provideService(SharedCallReads, callReads),
          Effect.provideService(CallStateCache, callState),
          Effect.provideService(SlugHintCache, slugHints),
          Effect.provideService(CacheHintBook, cacheHints),
        ),
      );
    const http = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const key = yield* accessHintKey(request);
      const named = yield* idFromName;
      const remember = (access: McpAccess) =>
        Effect.sync(() => {
          if (key === undefined || !binds(named, access)) return;
          accessHints.delete(key);
          accessHints.set(key, access);
          if (accessHints.size > accessHintLimit)
            accessHints.delete(accessHints.keys().next().value!);
        });
      const sequential = authenticatedMcp((access, address) =>
        serve(access, address).pipe(Effect.tap(() => remember(access))),
      );
      if (key === undefined) return yield* sequential;
      const hint = accessHints.get(key);
      const tool = request.headers[mcpToolHeader];
      if (
        hint === undefined ||
        request.method !== "POST" ||
        request.headers[mcpMethodHeader] !== "tools/call" ||
        (tool !== "call" && tool !== "execute" && tool !== "other")
      )
        return yield* sequential;
      return yield* rememberedMcp(
        {
          access: hint,
          binds: (fresh) => binds(named, fresh),
          remember,
          forget: Effect.sync(() => accessHints.delete(key)),
        },
        serve,
        sequential,
      );
    }).pipe(
      Effect.provide(executor),
      Effect.provide(identity),
      Effect.provide(HttpServer.layerServices),
    );
    const addressed = <E, R>(handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const header = request.headers["mcp-session-id"];
        let routed = handle;
        if (header !== undefined) {
          const parsed = parseMcpSessionId(header);
          if (Option.isNone(parsed) || parsed.value.objectId !== objectId)
            return mcpSessionNotFound();
          const sessionId = parsed.value.sessionId;
          routed = handle.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              request.modify({ headers: { ...request.headers, "mcp-session-id": sessionId } }),
            ),
          );
        }
        const response = yield* routed;
        yield* HttpEffect.appendPreResponseHandler((_request, sent) => {
          const sessionId = sent.headers["mcp-session-id"];
          return sessionId === undefined
            ? Effect.succeed(sent)
            : keys.pipe(
                Effect.flatMap((current) =>
                  signMcpSessionId(
                    current,
                    placement.twin ? { objectId, sessionId, twin: true } : { objectId, sessionId },
                  ),
                ),
                Effect.map((id) => HttpServerResponse.setHeader(sent, "mcp-session-id", id)),
              );
        });
        return response;
      });
    return {
      fetch: Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        addressed(
          new URL(request.url, "https://mcp.internal").pathname.startsWith("/api/mcp/approvals/")
            ? browser
            : isListing(request.method, request.headers[mcpMethodHeader])
              ? listing(Effect.provideService(http, SharedListReads, listReads))
              : http,
        ),
      ).pipe(
        keepAliveUnlessGatewayDoes,
        Effect.flatMap(observeMcpStream("session")),
        Effect.tap(() => hold.pipe(Effect.ignore)),
        Effect.tap((response) =>
          Effect.annotateCurrentSpan("http.response.status_code", response.status),
        ),
        answer,
        Effect.ensuring(
          Effect.suspend(() => Effect.annotateCurrentSpan("executor.mcp.colo", colo())),
        ),
        Effect.withSpan("mcp.session.request", {
          attributes: {
            "executor.mcp.object_id": state.id.toString(),
            "executor.mcp.activation_id": activation,
          },
        }),
        analytics.wrap,
        reportErrors,
        labelRestart,
        Effect.provideService(ExplainLostAnswer, explainLostAnswer),
        Effect.provideService(ObjectDatabase, database),
        objectRequest(requests, Cloudflare.DurableObjectEventScope),
      ),
      alarm: () => hold.pipe(Effect.ignore),
    } satisfies McpSessionHandler;
  });
});

interface McpSessionHandler {
  readonly fetch: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    unknown,
    HttpServerRequest.HttpServerRequest | Scope.Scope | RuntimeContext
  >;
  readonly alarm: () => Effect.Effect<void, never, RuntimeContext>;
}

export type McpSessionObject = Effect.Success<Effect.Success<ReturnType<typeof makeMcpSession>>>;

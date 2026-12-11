import {
  BearerAuthentication,
  Principal,
  SessionAuthentication,
  Unauthorized,
} from "@executor-js/hosted-server/auth";
import {
  OrganizationForbidden,
  OrganizationId,
  OrganizationMemberId,
  organizationOwner,
} from "@executor-js/hosted-server/organization";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Fiber, Layer, Schema } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { expect } from "vitest";
import { signBrowserWsTicket } from "../src/implementation/browser-ws-ticket.ts";
import { importMcpSessionKey, type McpSessionKeys } from "../src/implementation/mcp-session-id.ts";
import {
  browserChannelKey,
  cloudBrowserRoutes,
  type BrowserChannelClients,
  type DurableKvLike,
} from "../src/infrastructure/browser-channel.ts";
import {
  makeBrowserChannelObject,
  type DurableWebSocketsLike,
  type HibernatableSocketLike,
} from "../src/infrastructure/browser-channel-object.ts";
import declarations from "./browser-channel.verifies.ts";

const fullPolicy = { actions: { kind: "all" as const }, tools: { kind: "all" as const } };

const orgOneId = Schema.decodeUnknownSync(OrganizationId)("org_cloud_1");
const orgTwoId = Schema.decodeUnknownSync(OrganizationId)("org_cloud_2");
const memberId = Schema.decodeUnknownSync(OrganizationMemberId)("mem_cloud_1");
const viewer = Schema.decodeUnknownSync(Principal)({
  userId: "user-cloud-1",
  sessionId: "sess-cloud-1",
  name: "Cloud User",
});

const makeMemoryKv = (options?: {
  failPut?: () => boolean;
}): DurableKvLike & {
  readonly store: Map<string, unknown>;
} => {
  const store = new Map<string, unknown>();
  return {
    store,
    get: (key) => store.get(key),
    put: (key, value) => {
      if (options?.failPut?.()) throw new Error("KV write failed");
      store.set(key, structuredClone(value));
    },
    delete: (key) => store.delete(key),
    list: (opts) => {
      const prefix = opts?.prefix ?? "";
      return Array.from(store.entries())
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, structuredClone(value)] as [string, unknown]);
    },
  };
};

interface MockSocket extends HibernatableSocketLike {
  readonly sent: string[];
  readonly sentCount: (count: number) => Promise<void>;
  closed: { readonly code: number; readonly reason: string } | undefined;
  attachment: unknown;
  autoResponseAt: number | null;
}

const makeMockSocket = (): MockSocket => {
  const waiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
  const socket: MockSocket = {
    sent: [],
    sentCount: (count) =>
      socket.sent.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiters.push({ count, resolve });
          }),
    closed: undefined,
    attachment: undefined,
    autoResponseAt: null,
    send: (data) => {
      if (socket.closed !== undefined) throw new Error("socket closed");
      socket.sent.push(data);
      for (const waiter of waiters.splice(0)) {
        if (socket.sent.length >= waiter.count) waiter.resolve();
        else waiters.push(waiter);
      }
    },
    close: (code = 1005, reason = "") => {
      socket.closed ??= { code, reason };
    },
    serializeAttachment: (value) => {
      socket.attachment = structuredClone(value);
    },
    deserializeAttachment: () => structuredClone(socket.attachment),
  };
  return socket;
};

// external: hibernated sockets and their attachments outlive an evicted Durable Object in workerd.
const makeMockSockets = () => {
  const accepted: MockSocket[] = [];
  const tags = new Map<MockSocket, readonly string[]>();
  const state = { autoResponse: undefined as readonly [string, string] | undefined };
  const api: DurableWebSocketsLike = {
    acceptWebSocket: (socket, socketTags) => {
      accepted.push(socket as MockSocket);
      tags.set(socket as MockSocket, socketTags);
    },
    getWebSockets: () => accepted.filter((socket) => socket.closed === undefined),
    setPingAutoResponse: () => {
      state.autoResponse = ["ping", "pong"];
    },
    getAutoResponseTimestamp: (socket) => (socket as MockSocket).autoResponseAt,
    createWebSocketPair: () => {
      const server = makeMockSocket();
      return { client: { server }, server };
    },
    upgradeResponse: () => HttpServerResponse.empty({ status: 101 }),
  };
  return { api, accepted, tags, state };
};

const wsKeysEffect: Effect.Effect<McpSessionKeys> = Effect.all({
  current: importMcpSessionKey("11".repeat(32)),
  previous: importMcpSessionKey("22".repeat(32)),
});
const strangerKeys = Effect.all({
  current: importMcpSessionKey("33".repeat(32)),
  previous: importMcpSessionKey("44".repeat(32)),
});

const makeHarness = (options?: {
  readonly onSessionOpened?: (principal: {
    readonly userId: string;
    readonly organizationId?: string;
  }) => void;
}) => {
  const kvs = new Map<string, ReturnType<typeof makeMemoryKv>>();
  const socketStores = new Map<string, ReturnType<typeof makeMockSockets>>();
  const socketsFor = (name: string) => {
    let store = socketStores.get(name);
    if (store === undefined) {
      store = makeMockSockets();
      socketStores.set(name, store);
    }
    return store;
  };
  const objects = new Map<string, Effect.Success<ReturnType<typeof makeBrowserChannelObject>>>();
  const woken: string[] = [];
  const revokedCredentials = new Set<string>();
  let failKvPut = false;
  let credentialLookupUnavailable = false;

  const getObject = (name: string) =>
    Effect.gen(function* () {
      woken.push(name);
      const existing = objects.get(name);
      if (existing !== undefined) return existing;
      let kv = kvs.get(name);
      if (kv === undefined) {
        kv = makeMemoryKv({ failPut: () => failKvPut });
        kvs.set(name, kv);
      }
      const created = yield* makeBrowserChannelObject({
        config: {
          publicOrigin: "https://api.executor.sh",
          blockedOrigins: [
            "https://app.executor.sh",
            "https://api.executor.sh",
            "https://executor.sh",
            "https://signin.executor.sh",
          ],
        },
        kv,
        identity: { release: "test", version: "test-1" },
        sockets: socketsFor(name).api,
      });
      objects.set(name, created);
      return created;
    });

  const clients: BrowserChannelClients = {
    getByName: (name) => ({
      fetch: (request) =>
        getObject(name).pipe(
          Effect.flatMap((object) =>
            object.fetch.pipe(
              Effect.provideService(HttpServerRequest.HttpServerRequest, request),
              Effect.scoped,
            ),
          ),
          Effect.orDie,
        ),
      listPublic: (principal) =>
        getObject(name).pipe(
          Effect.flatMap((object) => object.listPublic(principal)),
          Effect.orDie,
        ),
      closeSession: (principal, sessionId) =>
        getObject(name).pipe(
          Effect.flatMap((object) => object.closeSession(principal, sessionId)),
          Effect.orDie,
        ),
      activeCredentials: (principal) =>
        getObject(name).pipe(
          Effect.flatMap((object) => object.activeCredentials(principal)),
          Effect.orDie,
        ),
      revokeSession: (principal, sessionId) =>
        getObject(name).pipe(
          Effect.flatMap((object) => object.revokeSession(principal, sessionId)),
          Effect.orDie,
        ),
    }),
  };

  const bearerAuth = Layer.succeed(BearerAuthentication, {
    origin: "https://app.executor.sh",
    resourceOrigins: {
      api: ["https://api.executor.sh"],
      mcp: ["https://mcp.executor.sh"],
    },
    issuer: "https://app.executor.sh/api/auth",
    authenticate: (headers, _organization, authOptions) => {
      const auth = headers.get("authorization");
      const user = { name: "Cloud User", email: "cloud@executor.example" };
      if (auth === "Bearer org1-browser-mcp") {
        if (authOptions?.browserMcp !== true) {
          return Effect.fail(new Unauthorized({}));
        }
        return Effect.succeed({
          userId: viewer.userId,
          organizationSlug: "acme",
          user,
          access: {
            organization: orgOneId,
            owner: organizationOwner(orgOneId),
            role: "owner" as const,
            memberId,
          },
          policy: fullPolicy,
        });
      }
      if (auth === "Bearer org1-full") {
        return Effect.succeed({
          userId: viewer.userId,
          organizationSlug: "acme",
          user,
          key: { id: "key_org1_full" as never },
          access: {
            organization: orgOneId,
            owner: organizationOwner(orgOneId),
            role: "owner" as const,
            memberId,
          },
          policy: fullPolicy,
        });
      }
      if (auth === "Bearer org2-full") {
        return Effect.succeed({
          userId: viewer.userId,
          organizationSlug: "beta",
          user,
          access: {
            organization: orgTwoId,
            owner: organizationOwner(orgTwoId),
            role: "owner" as const,
            memberId,
          },
          policy: fullPolicy,
        });
      }
      if (auth === "Bearer org1-limited") {
        return Effect.succeed({
          userId: viewer.userId,
          organizationSlug: "acme",
          user,
          access: {
            organization: orgOneId,
            owner: organizationOwner(orgOneId),
            role: "owner" as const,
            memberId,
          },
          policy: { actions: { kind: "selected", names: ["read"] }, tools: { kind: "all" } },
        });
      }
      return Effect.fail(new Unauthorized({}));
    },
  });

  const sessionAuth = Layer.succeed(SessionAuthentication, {
    origin: "https://app.executor.sh",
    resourceOrigins: {
      api: ["https://api.executor.sh"],
      mcp: ["https://mcp.executor.sh"],
    },
    current: (headers) => Effect.succeed(headers.get("cookie") === "session=valid" ? viewer : null),
    organization: (reference) => {
      if (reference === "acme") return Effect.succeed({ id: orgOneId, slug: "acme" });
      if (reference === "beta") return Effect.succeed({ id: orgTwoId, slug: "beta" });
      return Effect.fail(new OrganizationForbidden({}));
    },
    organizationSlug: (_headers, organization) =>
      organization === orgOneId
        ? Effect.succeed("acme")
        : organization === orgTwoId
          ? Effect.succeed("beta")
          : Effect.fail(new OrganizationForbidden({})),
    membership: (_principal, organization) =>
      organization === orgOneId || organization === orgTwoId
        ? Effect.succeed({ role: "owner" as const, memberId })
        : Effect.fail(new OrganizationForbidden({})),
    removeOrganization: () => Effect.succeed({ logo: null }),
    removeUser: () => Effect.void,
  });

  const mounted = cloudBrowserRoutes(clients, {
    dashboardOrigin: "https://app.executor.sh",
    publicOrigin: "https://api.executor.sh",
    allowedOrigins: ["https://app.executor.sh"],
    wsKeys: wsKeysEffect,
    verifyCredentialActive: (credentialRef) =>
      Effect.succeed(
        credentialLookupUnavailable
          ? "unavailable"
          : revokedCredentials.has(credentialRef)
            ? "inactive"
            : "active",
      ),
    ...(options?.onSessionOpened !== undefined
      ? {
          onSessionOpened: (principal) =>
            Effect.sync(() => {
              options.onSessionOpened?.(principal);
            }),
        }
      : {}),
  });

  const authLayer = Layer.mergeAll(bearerAuth, sessionAuth);
  const appHandler = HttpRouter.toWebHandler(
    mounted.routes.pipe(
      HttpRouter.provideRequest(authLayer),
      Layer.provide(HttpServer.layerServices),
    ),
  );
  const apiHostHandler = HttpRouter.toWebHandler(
    mounted.apiHostRoutes.pipe(
      HttpRouter.provideRequest(authLayer),
      Layer.provide(HttpServer.layerServices),
    ),
  );

  const direct = (
    handler: typeof mounted.api | typeof mounted.sessions | typeof mounted.disconnectSession,
    request: Request,
  ) =>
    handler.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request),
      ),
      Effect.provide(authLayer),
      Effect.scoped,
      Effect.orDie,
    );
  const gateway = {
    api: (request: Request) => direct(mounted.api, request),
    sessions: (request: Request) => direct(mounted.sessions, request),
    disconnect: (request: Request) => direct(mounted.disconnectSession, request),
  };
  const onObject = <A>(
    name: string,
    run: (object: Effect.Success<ReturnType<typeof makeBrowserChannelObject>>) => Effect.Effect<A>,
  ) => getObject(name).pipe(Effect.flatMap(run));

  return {
    app: appHandler.handler,
    apiHost: apiHostHandler.handler,
    gateway,
    onObject,
    socketsFor,
    woken,
    objects,
    kvs,
    revokedCredentials,
    setCredentialLookupUnavailable: (value: boolean) => {
      credentialLookupUnavailable = value;
    },
    setFailKvPut: (value: boolean) => {
      failKvPut = value;
    },
    getObject,
    dispose: async () => {
      await appHandler.dispose();
      await apiHostHandler.dispose();
    },
  };
};

const orgOnePrincipal = { userId: viewer.userId, organizationId: orgOneId };

type Harness = ReturnType<typeof makeHarness>;

const bodyOf = <A>(response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(() => HttpServerResponse.toWeb(response).json() as Promise<A>);

const openWsSession = (
  harness: Harness,
  instanceId: string,
  reason: "auto" | "manual" = "manual",
) =>
  Effect.gen(function* () {
    const response = yield* harness.gateway.api(
      new Request("https://api.executor.sh/api/browser-bridge/session", {
        method: "POST",
        headers: { authorization: "Bearer org1-full", "content-type": "application/json" },
        body: JSON.stringify({
          reason,
          client: { browser: "chrome", instanceId },
          connection: { name: instanceId },
        }),
      }),
    );
    const body = yield* bodyOf<{
      readonly sessionId: string;
      readonly wsPath?: string;
      readonly wsTicket?: string;
      readonly wsMaxAgeMs?: number;
      readonly wsDrain?: boolean;
    }>(response);
    return { status: response.status, body };
  });

const upgradeRequest = (path: string, ticket?: string, upgrade = true) =>
  new Request(
    `https://api.executor.sh${path}${ticket === undefined ? "" : `?ticket=${encodeURIComponent(ticket)}`}`,
    { headers: upgrade ? { upgrade: "websocket" } : {} },
  );

const openSocket = (harness: Harness, instanceId: string) =>
  Effect.gen(function* () {
    const opened = yield* openWsSession(harness, instanceId);
    expect(opened.status).toBe(200);
    const { sessionId, wsPath = "", wsTicket = "" } = opened.body;
    const upgraded = yield* harness.gateway.api(upgradeRequest(wsPath, wsTicket));
    expect(upgraded.status).toBe(101);
    const store = harness.socketsFor(browserChannelKey(orgOnePrincipal));
    const socket = store.accepted.at(-1);
    expect(socket).toBeDefined();
    return { sessionId, socket: socket ?? makeMockSocket(), store };
  });

const waitForSent = (socket: MockSocket, count: number) =>
  Effect.promise(() => socket.sentCount(count)).pipe(
    Effect.map(() => {
      expect(socket.sent.length).toBe(count);
    }),
  );

const callNavigate = (harness: Harness, id: number) =>
  harness.gateway.api(
    new Request("https://api.executor.sh/api/browser-bridge/mcp", {
      method: "POST",
      headers: { authorization: "Bearer org1-browser-mcp", "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "navigate", arguments: { url: `https://example.com/${id}` } },
      }),
    }),
  );

const callAnsweredOverSocket = (
  harness: Harness,
  sessionId: string,
  socket: MockSocket,
  id: number,
) =>
  Effect.gen(function* () {
    const sentBefore = socket.sent.length;
    const [settled] = yield* Effect.all(
      [
        callNavigate(harness, id),
        Effect.gen(function* () {
          yield* waitForSent(socket, sentBefore + 1);
          const frame = JSON.parse(socket.sent.at(-1) ?? "{}") as {
            type?: string;
            job?: { id: string; tool: string; args: { url?: string } };
          };
          expect(frame.type).toBe("job");
          expect(frame.job?.tool).toBe("navigate");
          expect(frame.job?.args.url).toBe(`https://example.com/${id}`);
          const jobId = frame.job?.id ?? "";
          const posted = yield* harness.gateway.api(
            new Request(
              `https://api.executor.sh/api/browser-bridge/session/${encodeURIComponent(sessionId)}/result`,
              {
                method: "POST",
                headers: {
                  authorization: "Bearer org1-full",
                  "content-type": "application/json",
                  "x-executor-job-id": jobId,
                },
                body: JSON.stringify({ jobId, result: { landed: `https://example.com/${id}` } }),
              },
            ),
          );
          expect(posted.status).toBe(200);
        }),
      ],
      { concurrency: "unbounded" },
    );
    expect(settled.status).toBe(200);
    const body = yield* bodyOf<{
      result?: { isError?: boolean; structuredContent?: { landed?: string } };
    }>(settled);
    expect(body.result?.isError).toBeUndefined();
    expect(body.result?.structuredContent?.landed).toBe(`https://example.com/${id}`);
  });

const listOrgOne = (harness: Harness) =>
  Effect.gen(function* () {
    const response = yield* harness.gateway.sessions(
      new Request("https://app.executor.sh/browsers/sessions?organization=acme", {
        headers: { cookie: "session=valid" },
      }),
    );
    expect(response.status).toBe(200);
    return yield* bodyOf<{
      sessions: Array<{
        sessionId: string;
        capabilities?: unknown;
        lastSeenAt?: number;
        transport: string;
        pending: number;
      }>;
    }>(response);
  });

const sessionIds = (listed: { readonly sessions: ReadonlyArray<{ readonly sessionId: string }> }) =>
  listed.sessions.map((session) => session.sessionId);

tests(declarations, {
  "ws-ticket-auth": property(
    {},
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => makeHarness()),
        (harness) =>
          Effect.gen(function* () {
            const opened = yield* openWsSession(harness, "inst-ws-auth");
            expect(opened.status).toBe(200);
            const { sessionId, wsPath = "", wsTicket = "" } = opened.body;
            expect(wsPath).toBe(`/api/browser-bridge/session/${encodeURIComponent(sessionId)}/ws`);
            expect(wsTicket.length).toBeGreaterThan(0);
            expect(opened.body.wsMaxAgeMs).toBe(1_800_000);

            const keys = yield* wsKeysEffect;
            const now = yield* Clock.currentTimeMillis;
            const [ticketBody = "", mac = ""] = wsTicket.split(".");
            const tampered = `${ticketBody}.${mac.startsWith("A") ? "B" : "A"}${mac.slice(1)}`;
            const expired = yield* signBrowserWsTicket(keys, {
              ...orgOnePrincipal,
              sessionId,
              nonce: "nonce-expired-0001",
              exp: now - 1,
              credentialRef: "key:key_org1_full",
            });
            const wrongSession = yield* signBrowserWsTicket(keys, {
              ...orgOnePrincipal,
              sessionId: "bbs_someone_else",
              nonce: "nonce-wrong-session-1",
              exp: now + 30_000,
              credentialRef: "key:key_org1_full",
            });
            const foreign = yield* signBrowserWsTicket(yield* strangerKeys, {
              ...orgOnePrincipal,
              sessionId,
              nonce: "nonce-foreign-00001",
              exp: now + 30_000,
              credentialRef: "key:key_org1_full",
            });

            harness.woken.length = 0;
            for (const ticket of [
              undefined,
              "",
              "not-a-ticket",
              tampered,
              expired,
              wrongSession,
              foreign,
            ]) {
              const refused = yield* harness.gateway.api(upgradeRequest(wsPath, ticket));
              expect(refused.status).toBe(401);
            }
            const plainGet = yield* harness.gateway.api(upgradeRequest(wsPath, wsTicket, false));
            expect(plainGet.status).toBe(426);
            expect(harness.woken).toEqual([]);

            const upgraded = yield* harness.gateway.api(upgradeRequest(wsPath, wsTicket));
            expect(upgraded.status).toBe(101);
            expect(harness.woken).toEqual([browserChannelKey(orgOnePrincipal)]);

            const replayed = yield* harness.gateway.api(upgradeRequest(wsPath, wsTicket));
            expect(replayed.status).toBe(401);
            expect(harness.socketsFor(browserChannelKey(orgOnePrincipal)).accepted).toHaveLength(1);
          }),
        (harness) => Effect.promise(() => harness.dispose()),
      ),
    { runs: 1 },
  ),
  "ws-hibernation": property(
    {},
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => makeHarness()),
        (harness) =>
          Effect.gen(function* () {
            const doKey = browserChannelKey(orgOnePrincipal);
            const { sessionId, socket, store } = yield* openSocket(harness, "inst-ws-1");
            expect(store.state.autoResponse).toEqual(["ping", "pong"]);
            expect(store.tags.get(socket)).toEqual([sessionId]);
            const attachment = socket.attachment as {
              sessionId?: string;
              principal?: unknown;
              instanceId?: string;
              maxAgeAt?: number;
            };
            expect(attachment.sessionId).toBe(sessionId);
            expect(attachment.principal).toEqual(orgOnePrincipal);
            expect(attachment.instanceId).toBe("inst-ws-1");
            expect(attachment.maxAgeAt).toBe((yield* Clock.currentTimeMillis) + 30 * 60_000);

            yield* callAnsweredOverSocket(harness, sessionId, socket, 1);

            yield* harness.onObject(doKey, (object) => object.webSocketMessage(socket, "ping"));
            expect(socket.sent.at(-1)).toBe("pong");
            const capabilities = { protocolVersion: 2, tools: ["navigate"], access: "all" };
            yield* harness.onObject(doKey, (object) =>
              object.webSocketMessage(
                socket,
                JSON.stringify({ type: "capabilities", capabilities }),
              ),
            );
            yield* harness.onObject(doKey, (object) =>
              object.webSocketMessage(socket, "{not json"),
            );

            harness.objects.delete(doKey);
            const afterHibernation = yield* listOrgOne(harness);
            expect(sessionIds(afterHibernation)).toEqual([sessionId]);
            expect(afterHibernation.sessions[0]?.capabilities).toEqual(capabilities);
            expect(afterHibernation.sessions[0]?.transport).toBe("websocket");

            harness.objects.delete(doKey);
            yield* callAnsweredOverSocket(harness, sessionId, socket, 2);

            harness.objects.delete(doKey);
            const disconnect = yield* harness.gateway.disconnect(
              new Request(
                `https://app.executor.sh/browsers/sessions/${encodeURIComponent(sessionId)}?organization=acme`,
                {
                  method: "DELETE",
                  headers: { cookie: "session=valid", origin: "https://app.executor.sh" },
                },
              ),
            );
            expect(disconnect.status).toBe(200);
            expect(socket.closed).toEqual({ code: 4100, reason: "session_disconnected" });
            const persistedKeys = Array.from(harness.kvs.get(doKey)?.store.keys() ?? []);
            expect(persistedKeys.some((key) => key.startsWith("disconnected:"))).toBe(true);
            expect(sessionIds(yield* listOrgOne(harness))).toEqual([]);

            const stale = yield* openSocket(harness, "inst-ws-2");
            stale.socket.attachment = {
              ...(stale.socket.attachment as Record<string, unknown>),
              maxAgeAt: yield* Clock.currentTimeMillis,
            };
            harness.objects.delete(doKey);
            const afterExpiry = yield* listOrgOne(harness);
            expect(stale.socket.closed).toEqual({ code: 4001, reason: "session_refresh_required" });
            expect(sessionIds(afterExpiry)).not.toContain(stale.sessionId);

            const closing = yield* openSocket(harness, "inst-ws-3");
            const autoTs = (yield* Clock.currentTimeMillis) + 15_000;
            closing.socket.autoResponseAt = autoTs;
            const warmList = yield* listOrgOne(harness);
            expect(
              warmList.sessions.find((item) => item.sessionId === closing.sessionId)?.lastSeenAt,
            ).toBe(autoTs);
            expect(sessionIds(warmList)).toContain(closing.sessionId);

            harness.revokedCredentials.add("key:key_org1_full");
            const revokedCall = yield* harness.gateway.api(
              new Request("https://app.executor.sh/api/browser-bridge/mcp", {
                method: "POST",
                headers: {
                  authorization: "Bearer org1-browser-mcp",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 99,
                  method: "tools/call",
                  params: { name: "tabs.list", arguments: {} },
                }),
              }),
            );
            expect(revokedCall.status).toBe(200);
            const revokedPayload = yield* bodyOf<{
              result?: { isError?: boolean; content?: Array<{ text?: string }> };
            }>(revokedCall);
            expect(revokedPayload.result?.isError).toBe(true);
            expect(closing.socket.closed).toEqual({ code: 4003, reason: "credential_revoked" });
            harness.revokedCredentials.delete("key:key_org1_full");

            const closing2 = yield* openSocket(harness, "inst-ws-4");
            expect(sessionIds(yield* listOrgOne(harness))).toContain(closing2.sessionId);
            closing2.socket.close(1000, "bye");
            yield* harness.onObject(doKey, (object) => object.webSocketClose(closing2.socket));
            expect(sessionIds(yield* listOrgOne(harness))).not.toContain(closing2.sessionId);
          }),
        (harness) => Effect.promise(() => harness.dispose()),
      ),
    { runs: 1 },
  ),
  "ws-rotation": property(
    {},
    () =>
      Effect.gen(function* () {
        const controlled = yield* makeControlledClock(Date.UTC(2026, 0, 1));
        yield* Effect.acquireUseRelease(
          Effect.sync(() => makeHarness()),
          (harness) =>
            Effect.gen(function* () {
              const doKey = browserChannelKey(orgOnePrincipal);
              const rotating = yield* openSocket(harness, "work");
              const other = yield* openSocket(harness, "home");
              rotating.socket.attachment = {
                ...(rotating.socket.attachment as Record<string, unknown>),
                maxAgeAt: (yield* Clock.currentTimeMillis) + 120_000,
              };
              harness.objects.delete(doKey);
              const ambiguous = yield* bodyOf<{ result: { content: Array<{ text: string }> } }>(
                yield* callNavigate(harness, 20),
              );
              expect(ambiguous.result.content[0]?.text).toContain("Multiple browsers");
              expect(other.socket.sent).toEqual([]);
              expect(rotating.socket.closed).toBeUndefined();
              other.socket.close(1000, "bye");
              yield* harness.onObject(doKey, (object) => object.webSocketClose(other.socket));

              const answer = (socket: MockSocket, id: number) =>
                Effect.gen(function* () {
                  const frame = JSON.parse(socket.sent[0] ?? "{}") as {
                    job: { id: string; args: { url: string } };
                  };
                  expect(frame.job.args.url).toBe(`https://example.com/${id}`);
                  const posted = yield* harness.gateway.api(
                    new Request(
                      `https://api.executor.sh/api/browser-bridge/session/${rotating.sessionId}/result`,
                      {
                        method: "POST",
                        headers: {
                          authorization: "Bearer org1-full",
                          "content-type": "application/json",
                        },
                        body: JSON.stringify({
                          jobId: frame.job.id,
                          result: { landed: frame.job.args.url },
                        }),
                      },
                    ),
                  );
                  expect(posted.status).toBe(200);
                });
              const [first, queued] = yield* Effect.all(
                [
                  callNavigate(harness, 21),
                  Effect.gen(function* () {
                    yield* waitForSent(rotating.socket, 1);
                    yield* harness.onObject(doKey, (object) =>
                      object.webSocketMessage(rotating.socket, JSON.stringify({ type: "drain" })),
                    );
                    expect(rotating.socket.sent[1]).toBe(JSON.stringify({ type: "drained" }));
                    yield* answer(rotating.socket, 21);
                    const [second] = yield* Effect.all(
                      [
                        callNavigate(harness, 22),
                        Effect.gen(function* () {
                          yield* controlled.sleeping("30 seconds");
                          expect((yield* listOrgOne(harness)).sessions[0]?.pending).toBe(1);
                          expect(rotating.socket.sent).toHaveLength(2);
                          rotating.socket.close(1000, "refresh");
                          yield* harness.onObject(doKey, (object) =>
                            object.webSocketClose(rotating.socket),
                          );
                          expect(sessionIds(yield* listOrgOne(harness))).toEqual([
                            rotating.sessionId,
                          ]);
                          const refreshed = yield* openWsSession(harness, "work", "auto");
                          expect(refreshed.body.wsDrain).toBe(true);
                          expect(refreshed.body.sessionId).toBe(rotating.sessionId);
                          const upgraded = yield* harness.gateway.api(
                            upgradeRequest(refreshed.body.wsPath ?? "", refreshed.body.wsTicket),
                          );
                          expect(upgraded.status).toBe(101);
                          const replacement = rotating.store.accepted.at(-1);
                          if (!replacement) throw new Error("expected replacement socket");
                          expect(replacement.sent).toHaveLength(1);
                          yield* answer(replacement, 22);
                        }),
                      ],
                      { concurrency: "unbounded" },
                    );
                    return second;
                  }),
                ],
                { concurrency: "unbounded" },
              );
              expect(first.status).toBe(200);
              const result = yield* bodyOf<{ result: { structuredContent: { landed: string } } }>(
                queued,
              );
              expect(result.result.structuredContent.landed).toBe("https://example.com/22");
              expect((yield* listOrgOne(harness)).sessions[0]?.transport).toBe("websocket");

              const expired = yield* openSocket(harness, "delayed");
              expired.socket.attachment = {
                ...(expired.socket.attachment as Record<string, unknown>),
                maxAgeAt: yield* Clock.currentTimeMillis,
              };
              harness.objects.delete(doKey);
              const duringExpiry = yield* bodyOf<{ result: { content: Array<{ text: string }> } }>(
                yield* callNavigate(harness, 23),
              );
              expect(duringExpiry.result.content[0]?.text).toContain("Specify a connection");
              expect(expired.socket.closed?.code).toBe(4001);
              expect(sessionIds(yield* listOrgOne(harness))).toEqual([rotating.sessionId]);
              harness.objects.delete(doKey);
              const afterEviction = yield* bodyOf<{ result: { content: Array<{ text: string }> } }>(
                yield* callNavigate(harness, 24),
              );
              expect(afterEviction.result.content[0]?.text).toContain("Specify a connection");
              yield* controlled.advance("31 seconds");
              const current = rotating.store.accepted.at(-2);
              if (!current) throw new Error("expected live socket");
              yield* callAnsweredOverSocket(harness, rotating.sessionId, current, 25);
            }),
          (harness) => Effect.promise(() => harness.dispose()),
        ).pipe(Effect.provideService(Clock.Clock, controlled.clock));
      }),
    { runs: 1 },
  ),
  "gateway-auth": property(
    {},
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => makeHarness()),
        (harness) =>
          Effect.gen(function* () {
            const unauth = yield* Effect.promise(() =>
              harness.app(new Request("https://app.executor.sh/api/browser-bridge/sessions")),
            );
            expect(unauth.status).toBe(401);

            const limited = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/api/browser-bridge/session", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-limited",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ client: { browser: "chrome", instanceId: "inst-lim" } }),
                }),
              ),
            );
            expect(limited.status).toBe(403);
            expect(harness.woken).toEqual([]);

            const mcpOnlyOnSession = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/api/browser-bridge/session", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-browser-mcp",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ client: { browser: "chrome", instanceId: "inst-mcp" } }),
                }),
              ),
            );
            expect(mcpOnlyOnSession.status).toBe(401);
            expect(harness.woken).toEqual([]);

            const mcpOnlyOnMcp = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/api/browser-bridge/mcp", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-browser-mcp",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
                }),
              ),
            );
            expect(mcpOnlyOnMcp.status).toBe(200);

            const directObject = yield* harness.getObject("direct-probe");
            const spoofedReq = HttpServerRequest.fromWeb(
              new Request("https://api.executor.sh/api/browser-bridge/sessions"),
            );
            const directRes = yield* directObject.fetch.pipe(
              Effect.provideService(HttpServerRequest.HttpServerRequest, spoofedReq),
              Effect.scoped,
            );
            expect(directRes.status).toBe(403);
          }),
        (harness) => Effect.promise(() => harness.dispose()),
      ),
    { runs: 1 },
  ),
  "lookup-unavailable": property(
    {},
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => makeHarness()),
        (harness) =>
          Effect.gen(function* () {
            const opened = yield* openWsSession(harness, "outage-recovery");
            expect(opened.status).toBe(200);
            const wsPath = opened.body.wsPath ?? "";
            const wsTicket = opened.body.wsTicket ?? "";
            expect(wsPath).not.toBe("");
            expect(wsTicket).not.toBe("");
            harness.setCredentialLookupUnavailable(true);
            const unavailableUpgrade = yield* harness.gateway.api(upgradeRequest(wsPath, wsTicket));
            expect(unavailableUpgrade.status).toBe(503);
            const store = harness.socketsFor(browserChannelKey(orgOnePrincipal));
            expect(store.accepted).toHaveLength(0);
            harness.setCredentialLookupUnavailable(false);
            const recoveredUpgrade = yield* harness.gateway.api(upgradeRequest(wsPath, wsTicket));
            expect(recoveredUpgrade.status).toBe(101);
            const socket = store.accepted[0];
            expect(socket).toBeDefined();
            if (socket === undefined) throw new Error("expected recovered WebSocket");

            const listTools = () =>
              harness.gateway.api(
                new Request("https://api.executor.sh/api/browser-bridge/mcp", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-browser-mcp",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
                }),
              );
            harness.setCredentialLookupUnavailable(true);
            const unavailableCall = yield* listTools();
            expect(unavailableCall.status).toBe(503);
            expect(socket.closed).toBeUndefined();
            harness.setCredentialLookupUnavailable(false);
            const recoveredCall = yield* listTools();
            expect(recoveredCall.status).toBe(200);
            expect(socket.closed).toBeUndefined();
            const preserved = yield* harness.onObject(
              browserChannelKey(orgOnePrincipal),
              (object) => object.listPublic(orgOnePrincipal),
            );
            expect(preserved.sessions.map((session) => session.sessionId)).toEqual([
              opened.body.sessionId,
            ]);
          }),
        (harness) => Effect.promise(() => harness.dispose()),
      ),
    { runs: 1 },
  ),
  "do-routing-and-persistence": property(
    {},
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const openedPrincipals: Array<{
            readonly userId: string;
            readonly organizationId?: string;
          }> = [];
          return {
            openedPrincipals,
            harness: makeHarness({
              onSessionOpened: (principal) => {
                openedPrincipals.push(principal);
              },
            }),
          };
        }),
        ({ harness, openedPrincipals }) =>
          Effect.gen(function* () {
            const openOrg1 = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/api/browser-bridge/session", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-full",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    client: { browser: "chrome", instanceId: "inst-cloud-1" },
                    connection: { name: "chrome-linux" },
                  }),
                }),
              ),
            );
            expect(openOrg1.status).toBe(200);
            const session1 = (yield* Effect.promise(() => openOrg1.json())) as {
              sessionId: string;
              connection: string;
              protectedOrigins?: string[];
            };
            expect(session1.connection).toBe("chrome-linux");
            expect(session1.protectedOrigins).toContain("https://executor.sh");
            expect(session1.protectedOrigins).toContain("https://signin.executor.sh");
            expect(openedPrincipals).toEqual([{ userId: viewer.userId, organizationId: orgOneId }]);

            const oversizedInstance = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/api/browser-bridge/session", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-full",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    client: { browser: "chrome", instanceId: "x".repeat(200) },
                  }),
                }),
              ),
            );
            expect(oversizedInstance.status).toBe(400);

            for (const blockedUrl of [
              "https://executor.sh/org/acme/settings",
              "https://signin.executor.sh/login",
            ]) {
              const navBlocked = yield* Effect.promise(() =>
                harness.app(
                  new Request("https://app.executor.sh/api/browser-bridge/mcp", {
                    method: "POST",
                    headers: {
                      authorization: "Bearer org1-browser-mcp",
                      "content-type": "application/json",
                    },
                    body: JSON.stringify({
                      jsonrpc: "2.0",
                      id: 7,
                      method: "tools/call",
                      params: { name: "navigate", arguments: { url: blockedUrl } },
                    }),
                  }),
                ),
              );
              expect(navBlocked.status).toBe(200);
              const navJson = (yield* Effect.promise(() => navBlocked.json())) as {
                result?: { isError?: boolean; content?: Array<{ text?: string }> };
              };
              expect(navJson.result?.isError).toBe(true);
              expect(navJson.result?.content?.[0]?.text).toContain(
                "cannot navigate to the Executor server itself",
              );
            }

            const listOrg1 = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/browsers/sessions?organization=acme", {
                  headers: { cookie: "session=valid" },
                }),
              ),
            );
            expect(listOrg1.status).toBe(200);
            const org1Body = (yield* Effect.promise(() => listOrg1.json())) as {
              sessions: Array<{ sessionId: string; connection: string }>;
            };
            expect(org1Body.sessions.map((s) => s.sessionId)).toEqual([session1.sessionId]);

            const listOrg2 = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/browsers/sessions?organization=beta", {
                  headers: { cookie: "session=valid" },
                }),
              ),
            );
            expect(listOrg2.status).toBe(200);
            const org2Body = (yield* Effect.promise(() => listOrg2.json())) as {
              sessions: Array<{ sessionId: string }>;
            };
            expect(org2Body.sessions).toEqual([]);

            const crossOrigin = yield* Effect.promise(() =>
              harness.app(
                new Request(
                  `https://app.executor.sh/browsers/sessions/${encodeURIComponent(session1.sessionId)}?organization=acme`,
                  {
                    method: "DELETE",
                    headers: {
                      cookie: "session=valid",
                      origin: "https://evil.example",
                    },
                  },
                ),
              ),
            );
            expect(crossOrigin.status).toBe(403);

            harness.setFailKvPut(true);
            const failedDisconnect = yield* Effect.promise(() =>
              harness.app(
                new Request(
                  `https://app.executor.sh/browsers/sessions/${encodeURIComponent(session1.sessionId)}?organization=acme`,
                  {
                    method: "DELETE",
                    headers: {
                      cookie: "session=valid",
                      origin: "https://app.executor.sh",
                    },
                  },
                ),
              ),
            );
            expect(failedDisconnect.status).toBe(503);
            harness.setFailKvPut(false);

            const disconnect = yield* Effect.promise(() =>
              harness.app(
                new Request(
                  `https://app.executor.sh/browsers/sessions/${encodeURIComponent(session1.sessionId)}?organization=acme`,
                  {
                    method: "DELETE",
                    headers: {
                      cookie: "session=valid",
                      origin: "https://app.executor.sh",
                    },
                  },
                ),
              ),
            );
            expect(disconnect.status).toBe(200);

            const doKey = browserChannelKey({
              userId: viewer.userId,
              organizationId: orgOneId,
            });
            const persistedKeys = Array.from(harness.kvs.get(doKey)?.store.keys() ?? []);
            expect(persistedKeys.some((key) => key.startsWith("disconnected:"))).toBe(true);
            harness.objects.delete(doKey);

            const autoReconnect = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/api/browser-bridge/session", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-full",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    reason: "auto",
                    client: { browser: "chrome", instanceId: "inst-cloud-1" },
                    connection: { name: "chrome-linux" },
                  }),
                }),
              ),
            );
            expect(autoReconnect.status).toBe(410);

            const manualReconnect = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/api/browser-bridge/session", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer org1-full",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    reason: "manual",
                    client: { browser: "chrome", instanceId: "inst-cloud-1" },
                    connection: { name: "chrome-linux" },
                  }),
                }),
              ),
            );
            expect(manualReconnect.status).toBe(200);
            const reconnected = (yield* Effect.promise(() => manualReconnect.json())) as {
              sessionId: string;
            };

            const abortController = new AbortController();
            const pollReq = HttpServerRequest.fromWeb(
              new Request(
                `https://api.executor.sh/api/browser-bridge/session/${encodeURIComponent(reconnected.sessionId)}/jobs?waitMs=25000`,
                {
                  method: "GET",
                  headers: {
                    "x-executor-bridge-principal": JSON.stringify({
                      userId: viewer.userId,
                      organizationId: orgOneId,
                    }),
                  },
                  signal: abortController.signal,
                },
              ),
            );
            const activeObject = yield* harness.getObject(doKey);
            const pollFiber = yield* activeObject.fetch.pipe(
              Effect.provideService(HttpServerRequest.HttpServerRequest, pollReq),
              Effect.scoped,
              Effect.exit,
              Effect.forkChild,
            );
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            abortController.abort();
            const pollExit = yield* Fiber.await(pollFiber);
            expect(pollExit._tag).toBe("Success");
            if (pollExit._tag === "Success") {
              expect(pollExit.value._tag).toBe("Failure");
            }
          }),
        ({ harness }) => Effect.promise(() => harness.dispose()),
      ),
    { runs: 1 },
  ),
  "api-host-redirect": property(
    {},
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => makeHarness()),
        (harness) =>
          Effect.gen(function* () {
            const redirect = yield* Effect.promise(() =>
              harness.apiHost(new Request("https://api.executor.sh/browsers")),
            );
            expect(redirect.status).toBe(307);
            expect(redirect.headers.get("location")).toBe("https://app.executor.sh/browsers");

            const sessions = yield* Effect.promise(() =>
              harness.apiHost(
                new Request("https://api.executor.sh/api/browser-bridge/sessions", {
                  headers: { authorization: "Bearer org1-full" },
                }),
              ),
            );
            expect(sessions.status).toBe(200);

            const signedInNoOrg = yield* Effect.promise(() =>
              harness.app(
                new Request("https://app.executor.sh/browsers", {
                  headers: { cookie: "session=valid" },
                }),
              ),
            );
            expect(signedInNoOrg.status).toBe(302);
            expect(signedInNoOrg.headers.get("location")).toBe("/");
          }),
        (harness) => Effect.promise(() => harness.dispose()),
      ),
    { runs: 1 },
  ),
});

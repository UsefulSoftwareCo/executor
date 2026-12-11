import {
  BridgePrincipal,
  MAX_CAPABILITIES_BODY_BYTES,
  PICKUP_TIMEOUT_MS,
  PUSH_CLOSE_CREDENTIAL_REVOKED,
  PUSH_CLOSE_DISCONNECTED,
  makeBrowserBridge,
  type BrowserBridgeConfig,
  type DisconnectedInstanceRecord,
  type DisconnectedInstanceStore,
} from "@executor-js/browser-bridge";
import { HOSTED_BROWSER_UNAUTHORIZED_MESSAGE } from "@executor-js/hosted-server/browser-channel";
import { Clock, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { WorkerReport } from "../contracts/release.ts";
import {
  BROWSER_WS_MAX_AGE_MS,
  BROWSER_WS_TICKET_TTL_MS,
} from "../implementation/browser-ws-ticket.ts";
import {
  INTERNAL_HEADER_PREFIX,
  INTERNAL_PRINCIPAL_HEADER,
  INTERNAL_WS_CREDENTIAL_HEADER,
  INTERNAL_WS_NONCE_HEADER,
  type DurableKvLike,
} from "./browser-channel.ts";

const LEGACY_DISCONNECTED_STORE_KEY = "disconnected-instances";
const DISCONNECTED_KEY_PREFIX = "disconnected:";

const DisconnectedRecordSchema = Schema.Struct({
  key: Schema.String,
  credentialKey: Schema.String,
  disconnectedAt: Schema.Number,
});

const DisconnectedRecordsSchema = Schema.Array(DisconnectedRecordSchema);
const PrincipalJsonSchema = Schema.fromJsonString(BridgePrincipal);

const WS_REFRESH_KEY_PREFIX = "ws-refresh:";
const RefreshReservation = Schema.Struct({
  principal: BridgePrincipal,
  instanceId: Schema.optionalKey(Schema.String),
  until: Schema.Number,
});
const WS_NONCE_KEY_PREFIX = "ws-nonce:";
const WS_CAPABILITIES_KEY_PREFIX = "ws-caps:";
const WS_PATH_PATTERN = /^\/api\/browser-bridge\/session\/([^/]+)\/ws$/u;
const PATCH_SESSION_PATTERN = /^\/api\/browser-bridge\/session\/([^/]+)$/u;
export const WS_CLOSE_REFRESH_REQUIRED = 4001;
export const WS_CLOSE_CREDENTIAL_REVOKED = PUSH_CLOSE_CREDENTIAL_REVOKED;
export const WS_REFRESH_DRAIN_MS = 180_000;
const MAX_ATTACHMENT_BYTES = 1800;
const utf8Encoder = new TextEncoder();

// external: workerd caps a WebSocket attachment at 2,048 bytes, so capabilities live in DO KV.
export const WsSessionAttachment = Schema.Struct({
  socketId: Schema.String,
  sessionId: Schema.String,
  principal: BridgePrincipal,
  connection: Schema.String,
  browser: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  instanceId: Schema.optionalKey(Schema.String),
  credentialRef: Schema.optionalKey(Schema.String),
  connectedAt: Schema.Number,
  maxAgeAt: Schema.Number,
});
export type WsSessionAttachment = typeof WsSessionAttachment.Type;

export interface HibernatableSocketLike {
  readonly send: (data: string) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly serializeAttachment: (value: unknown) => void;
  readonly deserializeAttachment: () => unknown;
}

export interface DurableWebSocketsLike {
  readonly acceptWebSocket: (socket: HibernatableSocketLike, tags: string[]) => void;
  readonly getWebSockets: () => readonly HibernatableSocketLike[];
  // external: workerd answers a plain "ping" at the edge without waking a hibernated object.
  readonly setPingAutoResponse: () => void;
  readonly getAutoResponseTimestamp?: (socket: HibernatableSocketLike) => number | null;
  readonly createWebSocketPair: () => {
    readonly client: unknown;
    readonly server: HibernatableSocketLike;
  };
  readonly upgradeResponse: (client: unknown) => HttpServerResponse.HttpServerResponse;
}

export const durableObjectDisconnectedStore = (kv: DurableKvLike): DisconnectedInstanceStore => ({
  load: () => {
    const records = new Map<string, DisconnectedInstanceRecord>();
    try {
      const legacy = kv.get(LEGACY_DISCONNECTED_STORE_KEY);
      if (legacy !== undefined) {
        const decoded = Schema.decodeUnknownOption(DisconnectedRecordsSchema)(legacy);
        if (Option.isSome(decoded)) {
          for (const record of decoded.value) {
            records.set(record.key, record);
          }
        }
      }
      for (const [, value] of kv.list({ prefix: DISCONNECTED_KEY_PREFIX })) {
        const decoded = Schema.decodeUnknownOption(DisconnectedRecordSchema)(value);
        if (Option.isSome(decoded)) {
          records.set(decoded.value.key, decoded.value);
        }
      }
    } catch {
      return Array.from(records.values());
    }
    return Array.from(records.values());
  },
  save: (records: readonly DisconnectedInstanceRecord[]) => {
    const desired = new Map<string, DisconnectedInstanceRecord>();
    for (const record of records) {
      const kvKey = `${DISCONNECTED_KEY_PREFIX}${record.key}`;
      desired.set(kvKey, {
        key: record.key,
        credentialKey: record.credentialKey,
        disconnectedAt: record.disconnectedAt,
      });
    }
    for (const [kvKey, value] of desired) {
      kv.put(kvKey, value);
    }
    for (const [existingKey] of kv.list({ prefix: DISCONNECTED_KEY_PREFIX })) {
      if (!desired.has(existingKey)) {
        kv.delete(existingKey);
      }
    }
    if (kv.get(LEGACY_DISCONNECTED_STORE_KEY) !== undefined) {
      kv.delete(LEGACY_DISCONNECTED_STORE_KEY);
    }
  },
});

const stripNativeInternalHeaders = (incoming: Request): Request => {
  const headers = new Headers(incoming.headers);
  for (const key of Array.from(headers.keys())) {
    if (key.toLowerCase().startsWith(INTERNAL_HEADER_PREFIX)) {
      headers.delete(key);
    }
  }
  return new Request(incoming, { headers });
};

const abortOnSignal = (signal: AbortSignal): Effect.Effect<never> =>
  Effect.callback<never>((resume) => {
    if (signal.aborted) {
      resume(Effect.interrupt);
      return;
    }
    const onAbort = () => resume(Effect.interrupt);
    signal.addEventListener("abort", onAbort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", onAbort));
  });

const jsonResponse = (body: unknown, status: number) =>
  HttpServerResponse.fromWeb(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    }),
  );

const decodeAttachment = (socket: HibernatableSocketLike): Option.Option<WsSessionAttachment> => {
  let raw: unknown;
  try {
    raw = socket.deserializeAttachment();
  } catch {
    return Option.none();
  }
  return Schema.decodeUnknownOption(WsSessionAttachment)(raw);
};

const closeQuietly = (socket: HibernatableSocketLike, code: number, reason: string) => {
  try {
    socket.close(code, reason);
  } catch {
    void 0;
  }
};

const messageText = (message: string | ArrayBuffer): string =>
  typeof message === "string" ? message : new TextDecoder().decode(message);

export const makeBrowserChannelObject = (options: {
  readonly config?: Omit<BrowserBridgeConfig, "disconnectedStore">;
  readonly kv: DurableKvLike;
  readonly identity: WorkerReport;
  readonly sockets?: DurableWebSocketsLike;
}) =>
  Effect.gen(function* () {
    const { kv, sockets } = options;
    const reservations = new Map<string, typeof RefreshReservation.Type>();
    const forgetReservation = (key: string) => {
      reservations.delete(key);
      kv.delete(key);
    };
    const pruneReservations = (now: number) => {
      for (const [key, item] of reservations) {
        if (item.until <= now) forgetReservation(key);
      }
    };
    for (const [key, value] of kv.list({ prefix: WS_REFRESH_KEY_PREFIX })) {
      const decoded = Schema.decodeUnknownOption(RefreshReservation)(value);
      if (Option.isSome(decoded)) reservations.set(key, decoded.value);
    }
    pruneReservations(yield* Clock.currentTimeMillis);
    const reserveConnection = (attachment: WsSessionAttachment, now: number) => {
      pruneReservations(now);
      const key = WS_REFRESH_KEY_PREFIX + attachment.sessionId;
      const reservation = {
        principal: attachment.principal,
        ...(attachment.instanceId ? { instanceId: attachment.instanceId } : {}),
        until: now + (options.config?.pickupTimeoutMs ?? PICKUP_TIMEOUT_MS),
      };
      reservations.set(key, reservation);
      kv.put(key, reservation);
    };
    const bridge = yield* makeBrowserBridge({
      isAnotherBrowserRefreshing: (principal, instanceId, now) => {
        pruneReservations(now);
        for (const attachment of reservations.values()) {
          if (
            attachment.principal.userId === principal.userId &&
            attachment.principal.organizationId === principal.organizationId &&
            (!instanceId || attachment.instanceId !== instanceId)
          )
            return true;
        }
        return false;
      },
      unauthorizedMessage: HOSTED_BROWSER_UNAUTHORIZED_MESSAGE,
      ...options.config,
      disconnectedStore: durableObjectDisconnectedStore(options.kv),
    });
    const bound = new Map<
      string,
      {
        readonly socketId: string;
        readonly socket: HibernatableSocketLike;
        readonly attachment: WsSessionAttachment;
      }
    >();
    // external: workerd delivers webSocketClose after the object closes a socket, so a socket it
    // closed can still be listed by getWebSockets in the meantime.
    const closedSocketIds = new Set<string>();
    const markClosed = (socketId: string) => {
      closedSocketIds.add(socketId);
      while (closedSocketIds.size > 256) {
        const oldest = closedSocketIds.values().next().value;
        if (oldest === undefined) break;
        closedSocketIds.delete(oldest);
      }
    };

    const storedCapabilities = (sessionId: string): unknown => {
      try {
        return kv.get(`${WS_CAPABILITIES_KEY_PREFIX}${sessionId}`);
      } catch {
        return undefined;
      }
    };
    const storeCapabilities = (sessionId: string, capabilities: unknown) => {
      try {
        if (capabilities === undefined) kv.delete(`${WS_CAPABILITIES_KEY_PREFIX}${sessionId}`);
        else kv.put(`${WS_CAPABILITIES_KEY_PREFIX}${sessionId}`, capabilities);
      } catch {
        void 0;
      }
    };

    const socketLivenessAt = (socket: HibernatableSocketLike, fallback: number): number => {
      try {
        const autoTs = sockets?.getAutoResponseTimestamp?.(socket);
        if (typeof autoTs === "number" && Number.isFinite(autoTs) && autoTs > fallback) {
          return autoTs;
        }
      } catch {
        void 0;
      }
      return fallback;
    };

    const bindSocket = (socket: HibernatableSocketLike, attachment: WsSessionAttachment) =>
      Effect.gen(function* () {
        const entry = { socketId: attachment.socketId, socket, attachment };
        bound.set(attachment.sessionId, entry);
        const pushed = yield* bridge.bindPush(attachment.sessionId, attachment.principal, {
          sendJob: (job) => {
            try {
              socket.send(JSON.stringify({ type: "job", job }));
              return true;
            } catch {
              markClosed(attachment.socketId);
              if (bound.get(attachment.sessionId) === entry) bound.delete(attachment.sessionId);
              storeCapabilities(attachment.sessionId, undefined);
              closeQuietly(socket, 1011, "send_failed");
              return false;
            }
          },
          onClose: (code, reason) => {
            markClosed(attachment.socketId);
            if (bound.get(attachment.sessionId) === entry) bound.delete(attachment.sessionId);
            storeCapabilities(attachment.sessionId, undefined);
            closeQuietly(
              socket,
              code,
              code === PUSH_CLOSE_DISCONNECTED ? "session_disconnected" : reason,
            );
          },
        });
        if (!pushed && bound.get(attachment.sessionId) === entry) {
          bound.delete(attachment.sessionId);
        }
        return pushed;
      });

    const releaseSocket = (attachment: WsSessionAttachment) =>
      Effect.gen(function* () {
        const entry = bound.get(attachment.sessionId);
        if (entry !== undefined && entry.socketId !== attachment.socketId) return;
        bound.delete(attachment.sessionId);
        storeCapabilities(attachment.sessionId, undefined);
        yield* bridge.unbindPush(attachment.sessionId, attachment.principal);
      });

    // external: hibernation empties the object's memory while browser sockets stay open.
    const rehydrate = Effect.gen(function* () {
      if (sockets === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      let live: readonly HibernatableSocketLike[];
      try {
        live = sockets.getWebSockets();
      } catch {
        return;
      }
      const activeWsSessionIds = new Set<string>();
      for (const socket of live) {
        const decoded = decodeAttachment(socket);
        if (Option.isNone(decoded)) {
          closeQuietly(socket, 1011, "invalid_session_state");
          continue;
        }
        const attachment = decoded.value;
        if (closedSocketIds.has(attachment.socketId)) continue;
        const entry = bound.get(attachment.sessionId);
        const livenessAt = socketLivenessAt(socket, attachment.connectedAt);
        if (now >= attachment.maxAgeAt) {
          const inflight =
            now < attachment.maxAgeAt + WS_REFRESH_DRAIN_MS &&
            (yield* bridge.hasInflight(attachment.sessionId, attachment.principal));
          if (entry?.socketId === attachment.socketId) {
            yield* bridge.beginPushRefresh(attachment.sessionId, attachment.principal);
          }
          if (!inflight) {
            markClosed(attachment.socketId);
            closeQuietly(socket, WS_CLOSE_REFRESH_REQUIRED, "session_refresh_required");
            if (entry === undefined || entry.socketId === attachment.socketId) {
              reserveConnection(attachment, now);
              yield* releaseSocket(attachment);
            }
            continue;
          }
        }
        if (entry !== undefined) {
          if (entry.socketId !== attachment.socketId) {
            markClosed(attachment.socketId);
            closeQuietly(socket, 4000, "session_replaced");
          } else {
            yield* bridge.touchSession(attachment.sessionId, attachment.principal, livenessAt);
            activeWsSessionIds.add(attachment.sessionId);
          }
          continue;
        }
        const capabilities = storedCapabilities(attachment.sessionId);
        const restored = yield* bridge.restoreSession({
          sessionId: attachment.sessionId,
          principal: attachment.principal,
          connection: attachment.connection,
          ...(attachment.browser !== undefined ? { browser: attachment.browser } : {}),
          ...(attachment.label !== undefined ? { label: attachment.label } : {}),
          ...(attachment.instanceId !== undefined ? { instanceId: attachment.instanceId } : {}),
          ...(capabilities !== undefined ? { capabilities } : {}),
          connectedAt: attachment.connectedAt,
          lastSeenAt: livenessAt,
        });
        if (!restored) {
          markClosed(attachment.socketId);
          storeCapabilities(attachment.sessionId, undefined);
          closeQuietly(socket, PUSH_CLOSE_DISCONNECTED, "session_disconnected");
          continue;
        }
        const boundOk = yield* bindSocket(socket, attachment);
        if (boundOk) activeWsSessionIds.add(attachment.sessionId);
      }
      try {
        for (const [key] of kv.list({ prefix: WS_CAPABILITIES_KEY_PREFIX })) {
          const sessionId = key.slice(WS_CAPABILITIES_KEY_PREFIX.length);
          if (!activeWsSessionIds.has(sessionId) && !bound.has(sessionId)) {
            kv.delete(key);
          }
        }
      } catch {
        void 0;
      }
    });

    const redeemNonce = (nonce: string, now: number): boolean => {
      try {
        for (const [key, expiresAt] of kv.list({ prefix: WS_NONCE_KEY_PREFIX })) {
          if (typeof expiresAt !== "number" || expiresAt <= now) kv.delete(key);
        }
        const key = `${WS_NONCE_KEY_PREFIX}${nonce}`;
        const seen = kv.get(key);
        if (typeof seen === "number" && seen > now) return false;
        kv.put(key, now + BROWSER_WS_TICKET_TTL_MS);
        return true;
      } catch {
        return false;
      }
    };

    const fitAttachment = (attachment: WsSessionAttachment): WsSessionAttachment => {
      const fits = (candidate: WsSessionAttachment) =>
        utf8Encoder.encode(JSON.stringify(Schema.encodeSync(WsSessionAttachment)(candidate)))
          .byteLength <= MAX_ATTACHMENT_BYTES;
      if (fits(attachment)) return attachment;
      const trimmed: WsSessionAttachment = {
        socketId: attachment.socketId,
        sessionId: attachment.sessionId,
        principal: attachment.principal,
        connection: attachment.connection.slice(0, 64),
        ...(attachment.browser !== undefined ? { browser: attachment.browser.slice(0, 32) } : {}),
        ...(attachment.label !== undefined ? { label: attachment.label.slice(0, 64) } : {}),
        ...(attachment.instanceId !== undefined ? { instanceId: attachment.instanceId } : {}),
        ...(attachment.credentialRef !== undefined
          ? { credentialRef: attachment.credentialRef }
          : {}),
        connectedAt: attachment.connectedAt,
        maxAgeAt: attachment.maxAgeAt,
      };
      if (fits(trimmed)) return trimmed;
      return {
        socketId: attachment.socketId,
        sessionId: attachment.sessionId,
        principal: attachment.principal,
        connection: attachment.connection.slice(0, 64),
        ...(attachment.instanceId !== undefined ? { instanceId: attachment.instanceId } : {}),
        ...(attachment.credentialRef !== undefined
          ? { credentialRef: attachment.credentialRef }
          : {}),
        connectedAt: attachment.connectedAt,
        maxAgeAt: attachment.maxAgeAt,
      };
    };

    const upgrade = (
      principal: BridgePrincipal,
      rawSessionId: string,
      nonce: string | undefined,
      credentialRef: string | undefined,
    ) =>
      Effect.gen(function* () {
        if (sockets === undefined) {
          return jsonResponse({ error: "unknown browser-bridge path" }, 404);
        }
        let sessionId: string;
        try {
          sessionId = decodeURIComponent(rawSessionId);
        } catch {
          return jsonResponse({ error: "invalid session id" }, 400);
        }
        const now = yield* Clock.currentTimeMillis;
        if (nonce === undefined || nonce.length === 0 || !redeemNonce(nonce, now)) {
          return jsonResponse(
            { error: HOSTED_BROWSER_UNAUTHORIZED_MESSAGE, code: "unauthorized" },
            401,
          );
        }
        const snapshot = yield* bridge.snapshotSession(sessionId, principal);
        if (snapshot === undefined) {
          return jsonResponse({ error: "session not found" }, 404);
        }
        const attachment = fitAttachment({
          socketId: nonce,
          sessionId,
          principal: snapshot.principal,
          connection: snapshot.connection,
          ...(snapshot.browser !== undefined ? { browser: snapshot.browser } : {}),
          ...(snapshot.label !== undefined ? { label: snapshot.label } : {}),
          ...(snapshot.instanceId !== undefined ? { instanceId: snapshot.instanceId } : {}),
          ...(credentialRef !== undefined && credentialRef.length > 0 ? { credentialRef } : {}),
          connectedAt: snapshot.connectedAt,
          maxAgeAt: now + BROWSER_WS_MAX_AGE_MS,
        });
        const encodedAttachment = Schema.encodeSync(WsSessionAttachment)(attachment);
        if (
          utf8Encoder.encode(JSON.stringify(encodedAttachment)).byteLength > MAX_ATTACHMENT_BYTES
        ) {
          return jsonResponse({ error: "session metadata exceeds websocket limit" }, 400);
        }
        const previous = bound.get(sessionId);
        if (previous !== undefined) {
          markClosed(previous.socketId);
          bound.delete(sessionId);
          closeQuietly(previous.socket, 4000, "session_replaced");
        }
        const { client, server } = sockets.createWebSocketPair();
        sockets.acceptWebSocket(server, [sessionId]);
        sockets.setPingAutoResponse();
        server.serializeAttachment(encodedAttachment);
        storeCapabilities(sessionId, snapshot.capabilities);
        const boundOk = yield* bindSocket(server, attachment);
        if (!boundOk) {
          markClosed(attachment.socketId);
          storeCapabilities(sessionId, undefined);
          closeQuietly(server, 1011, "bind_failed");
          return jsonResponse({ error: "could not attach browser websocket" }, 409);
        }
        for (const [key, item] of reservations) {
          if (
            key === WS_REFRESH_KEY_PREFIX + sessionId ||
            (attachment.instanceId &&
              item.instanceId === attachment.instanceId &&
              item.principal.userId === principal.userId &&
              item.principal.organizationId === principal.organizationId)
          )
            forgetReservation(key);
        }
        return sockets.upgradeResponse(client);
      });

    const fetch = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const rawPrincipal = request.headers[INTERNAL_PRINCIPAL_HEADER];
      if (rawPrincipal === undefined) {
        return HttpServerResponse.fromWeb(
          new Response(JSON.stringify({ error: "Missing bridge principal", code: "forbidden" }), {
            status: 403,
            headers: { "content-type": "application/json", "cache-control": "no-store" },
          }),
        );
      }
      const decoded = Schema.decodeUnknownOption(PrincipalJsonSchema)(rawPrincipal);
      if (Option.isNone(decoded)) {
        return HttpServerResponse.fromWeb(
          new Response(JSON.stringify({ error: "Invalid bridge principal", code: "forbidden" }), {
            status: 403,
            headers: { "content-type": "application/json", "cache-control": "no-store" },
          }),
        );
      }
      yield* rehydrate;
      const principal = decoded.value;
      const pathname = new URL(request.url, "http://browser-channel").pathname;
      const wsMatch = pathname.match(WS_PATH_PATTERN);
      if (wsMatch !== null && request.method === "GET") {
        return yield* upgrade(
          principal,
          wsMatch[1] ?? "",
          request.headers[INTERNAL_WS_NONCE_HEADER],
          request.headers[INTERNAL_WS_CREDENTIAL_HEADER],
        );
      }
      const incoming = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
      const cleanWeb = stripNativeInternalHeaders(incoming);
      const response = yield* bridge
        .handle(cleanWeb, principal)
        .pipe(Effect.raceFirst(abortOnSignal(incoming.signal)));
      const patchMatch = request.method === "PATCH" ? pathname.match(PATCH_SESSION_PATTERN) : null;
      if (patchMatch !== null && response.status === 200) {
        let sessionId: string | undefined;
        try {
          sessionId = decodeURIComponent(patchMatch[1] ?? "");
        } catch {
          sessionId = undefined;
        }
        if (sessionId !== undefined && bound.has(sessionId)) {
          const snapshot = yield* bridge.snapshotSession(sessionId, principal);
          if (snapshot !== undefined) storeCapabilities(sessionId, snapshot.capabilities);
        }
      }
      return HttpServerResponse.fromWeb(response);
    });

    const webSocketMessage = (socket: HibernatableSocketLike, message: string | ArrayBuffer) =>
      Effect.gen(function* () {
        yield* rehydrate;
        const text = messageText(message);
        if (text === "ping") {
          try {
            socket.send("pong");
          } catch {
            void 0;
          }
          return;
        }
        if (text.length > MAX_CAPABILITIES_BODY_BYTES) return;
        let frame: unknown;
        try {
          frame = JSON.parse(text);
        } catch {
          return;
        }
        if (frame === null || typeof frame !== "object" || Array.isArray(frame)) return;
        const record = frame as Record<string, unknown>;
        const attachment = decodeAttachment(socket);
        if (Option.isNone(attachment)) return;
        const entry = bound.get(attachment.value.sessionId);
        if (entry === undefined || entry.socketId !== attachment.value.socketId) return;
        if (record.type === "drain") {
          if (
            yield* bridge.beginPushRefresh(attachment.value.sessionId, attachment.value.principal)
          ) {
            try {
              reserveConnection(attachment.value, yield* Clock.currentTimeMillis);
              socket.send(JSON.stringify({ type: "drained" }));
            } catch {
              closeQuietly(socket, WS_CLOSE_REFRESH_REQUIRED, "session_refresh_required");
            }
          }
          return;
        }
        if (record.type !== "capabilities" || record.capabilities === undefined) return;
        const updated = yield* bridge.updateCapabilities(
          attachment.value.sessionId,
          attachment.value.principal,
          record.capabilities,
        );
        if (updated) storeCapabilities(attachment.value.sessionId, record.capabilities);
      });

    const webSocketClose = (socket: HibernatableSocketLike) =>
      Effect.gen(function* () {
        const closing = decodeAttachment(socket);
        if (Option.isSome(closing) && !bound.has(closing.value.sessionId)) {
          markClosed(closing.value.socketId);
        }
        yield* rehydrate;
        const attachment = closing;
        if (Option.isSome(attachment)) {
          markClosed(attachment.value.socketId);
          yield* releaseSocket(attachment.value);
        }
        closeQuietly(socket, 1000, "closed");
      });

    return {
      fetch,
      listPublic: (principal: BridgePrincipal) =>
        Effect.gen(function* () {
          yield* rehydrate;
          const sessions = yield* bridge.listPublic(principal);
          const now = yield* Clock.currentTimeMillis;
          return { sessions, now };
        }),
      closeSession: (principal: BridgePrincipal, sessionId: string) =>
        Effect.gen(function* () {
          yield* rehydrate;
          return yield* bridge.closeSession(principal, sessionId);
        }),
      activeCredentials: (principal: BridgePrincipal) =>
        Effect.gen(function* () {
          yield* rehydrate;
          const entries: Array<{ readonly sessionId: string; readonly credentialRef?: string }> =
            [];
          for (const [sessionId, entry] of bound) {
            if (
              entry.attachment.principal.userId !== principal.userId ||
              entry.attachment.principal.organizationId !== principal.organizationId
            ) {
              continue;
            }
            entries.push({
              sessionId,
              ...(entry.attachment.credentialRef !== undefined
                ? { credentialRef: entry.attachment.credentialRef }
                : {}),
            });
          }
          return entries;
        }),
      revokeSession: (principal: BridgePrincipal, sessionId: string) =>
        Effect.gen(function* () {
          yield* rehydrate;
          return yield* bridge.revokeSession(
            principal,
            sessionId,
            WS_CLOSE_CREDENTIAL_REVOKED,
            "credential_revoked",
          );
        }),
      webSocketMessage,
      webSocketClose,
      webSocketError: webSocketClose,
      build: () => Effect.succeed(options.identity),
    };
  });

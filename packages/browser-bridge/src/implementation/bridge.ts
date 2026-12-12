// external: the extension long-polls this process while an agent waits on it.
// Sessions live in memory in a single server process (multi-replica deployments must pin browser-bridge traffic to one instance).
// App code runs one invocation at a time inside workerd, so this cannot be an app.
import { Clock, Deferred, Duration, Effect, Fiber, Layer, Option, Ref, Semaphore } from "effect";
import {
  AGENT_TOOLS,
  DEFAULT_CONNECTION,
  DEFAULT_MAX_PENDING_PER_SESSION,
  DEFAULT_MAX_SESSIONS_PER_CREDENTIAL,
  JOB_ID_HEADER,
  MAX_CAPABILITIES_BODY_BYTES,
  MAX_MCP_BODY_BYTES,
  MAX_RESULT_ENVELOPE_OVERHEAD_BYTES,
  MAX_RESULT_JSON_BYTES,
  MAX_SESSION_BODY_BYTES,
  MCP_VERSION,
  MCP_VERSIONS,
  PICKUP_TIMEOUT_MS,
  SESSION_TTL_MS,
  browserCallTimeoutMs,
  sameOriginBrowserMutation,
  toolAddress,
  type BridgeCaller,
  type BridgePrincipal,
  type BrowserBridgeConfig,
  type BrowserToolCallInput,
  type BrowserToolCallOutcome,
  type DisconnectedInstanceRecord,
  type PublicSession,
} from "../contracts/protocol.ts";
import {
  BrowserBridge,
  PUSH_CLOSE_CREDENTIAL_REVOKED,
  PUSH_CLOSE_DISCONNECTED,
  PUSH_CLOSE_NORMAL,
  type BridgeAuthRefusal,
  type BridgePushHandlers,
  type BrowserBridgeService,
  type BrowserSessionSnapshot,
  type SyncBrowserBridge,
} from "../contracts/service.ts";

const DEFAULT_UNAUTHORIZED_MESSAGE =
  "browser bridge requires an API key (Authorization: Bearer … or x-api-key); a browser session cookie is not accepted";
const MAX_INSTANCE_ID_LENGTH = 128;
const MAX_CLIENT_FIELD_LENGTH = 128;
const LEGACY_DEFAULT_CONNECTION_RE =
  /^(linux|mac|win)-(chrome|brave|edge|arc|vivaldi|opera|chromium)$/;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

interface BridgeJob {
  readonly id: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly createdAt: number;
  readonly executionMs: number;
  readonly caller?: BridgeCaller;
  readonly deferred: Deferred.Deferred<BrowserToolCallOutcome>;
  delivered: boolean;
  timerFiber: Fiber.Fiber<void, never> | undefined;
}

interface SessionWaiter {
  readonly deferred: Deferred.Deferred<ReadonlyArray<BridgeJob>>;
}

interface BridgeSession {
  readonly id: string;
  readonly userId: string;
  readonly organizationId?: string;
  readonly kind: string;
  readonly transport: string;
  readonly client?: Record<string, unknown>;
  capabilities?: unknown;
  readonly connection?: Record<string, unknown>;
  readonly instanceId?: string;
  readonly browser?: string;
  readonly clientLabel?: string;
  readonly label?: string;
  readonly connectionName: string;
  readonly createdAt: number;
  lastSeenAt: number;
  pending: BridgeJob[];
  readonly inflight: Map<string, BridgeJob>;
  waiters: SessionWaiter[];
  push?: BridgePushHandlers | undefined;
  pushBacked?: boolean;
  refreshing?: boolean;
}

type ReadBoundedJsonResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "too-large"; readonly bytes: number }
  | { readonly ok: false; readonly reason: "invalid" };

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function slug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return cleaned || DEFAULT_CONNECTION;
}

function preferredName(identity: { browser?: string; label?: string; requested?: string }): string {
  if (identity.requested && identity.requested !== DEFAULT_CONNECTION)
    return slug(identity.requested);
  if (identity.label) return slug(identity.label);
  const browser = identity.browser?.toLowerCase();
  if (!browser || browser === "chrome" || browser === "chromium") return DEFAULT_CONNECTION;
  return slug(browser);
}

function mcpRequestId(body: Record<string, unknown> | undefined): string | number | undefined {
  if (body === undefined || !Object.hasOwn(body, "id")) return undefined;
  const id = body.id;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

function mcpProtocolVersion(requested: string | undefined): string {
  return requested !== undefined && MCP_VERSIONS.has(requested) ? requested : MCP_VERSION;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const readBoundedJson = (
  request: Request,
  maxBytes: number,
): Effect.Effect<ReadBoundedJsonResult> =>
  Effect.gen(function* () {
    const contentLength = request.headers.get("content-length");
    if (contentLength !== null) {
      const parsedLength = Number(contentLength);
      if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
        return { ok: false as const, reason: "too-large" as const, bytes: parsedLength };
      }
    }
    const stream = request.body;
    if (stream === null) {
      return { ok: false as const, reason: "invalid" as const };
    }
    const streamed = yield* Effect.tryPromise({
      try: async (): Promise<
        | { readonly ok: true; readonly bytes: Uint8Array }
        | { readonly ok: false; readonly reason: "too-large"; readonly bytes: number }
        | { readonly ok: false; readonly reason: "invalid" }
      > => {
        const reader = stream.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value === undefined) continue;
            total += value.byteLength;
            if (total > maxBytes) {
              await reader.cancel().catch(() => undefined);
              return { ok: false, reason: "too-large", bytes: total };
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return { ok: true, bytes: merged };
      },
      catch: () => ({ ok: false as const, reason: "invalid" as const }),
    }).pipe(Effect.catch(() => Effect.succeed({ ok: false as const, reason: "invalid" as const })));
    if (!streamed.ok) return streamed;
    try {
      const text = utf8Decoder.decode(streamed.bytes);
      return { ok: true as const, value: JSON.parse(text) as unknown };
    } catch {
      return { ok: false as const, reason: "invalid" as const };
    }
  });

function mcpFailure(error: string) {
  return { content: [{ type: "text" as const, text: error }], isError: true as const };
}

function mcpResult(value: unknown) {
  const record = asRecord(value);
  if (record?.ok === false) {
    const message = readString(record.error) ?? "browser tool failed";
    const code = readString(record.code);
    const formatted =
      code !== undefined && code.length > 0 && !message.startsWith(`${code}:`)
        ? `${code}: ${message}`
        : message;
    return mcpFailure(formatted);
  }
  const mime = readString(record?.mime);
  const dataUrl = readString(record?.dataUrl);
  if (record && dataUrl?.startsWith("data:") && mime?.startsWith("image/")) {
    const summary = { ...record };
    delete summary.dataUrl;
    return {
      content: [
        { type: "image" as const, data: dataUrl.slice(dataUrl.indexOf(",") + 1), mimeType: mime },
        { type: "text" as const, text: JSON.stringify(summary) },
      ],
      structuredContent: summary,
    };
  }
  const pdf = readString(record?.dataBase64);
  if (record && mime === "application/pdf" && pdf) {
    const summary = { ...record };
    delete summary.dataBase64;
    return {
      content: [
        {
          type: "resource" as const,
          resource: { uri: "browser://page.pdf", mimeType: mime, blob: pdf },
        },
        { type: "text" as const, text: JSON.stringify(summary) },
      ],
      structuredContent: summary,
    };
  }
  return record !== undefined
    ? {
        content: [{ type: "text" as const, text: JSON.stringify(value) }],
        structuredContent: record,
      }
    : { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function publicView(session: BridgeSession): PublicSession {
  return {
    sessionId: session.id,
    kind: session.kind,
    transport: session.push ? "websocket" : session.transport,
    createdAt: session.createdAt,
    lastSeenAt: session.lastSeenAt,
    pending: session.pending.length,
    inflight: session.inflight.size,
    ...(session.client ? { client: session.client } : {}),
    ...(session.capabilities !== undefined ? { capabilities: session.capabilities } : {}),
    connection: session.connectionName,
    address: toolAddress(session.connectionName),
    ...(session.browser ? { browser: session.browser } : {}),
    ...(session.label ? { label: session.label } : {}),
  };
}

function sameCredential(session: BridgeSession, principal: BridgePrincipal): boolean {
  return session.userId === principal.userId && session.organizationId === principal.organizationId;
}

function visibleTo(session: BridgeSession, principal: BridgePrincipal): boolean {
  if (session.userId !== principal.userId) return false;
  if (principal.organizationId === undefined) return true;
  return session.organizationId === principal.organizationId;
}

function wireJob(job: BridgeJob) {
  return {
    id: job.id,
    tool: job.tool,
    args: job.args,
    ...(job.caller ? { caller: job.caller } : {}),
  };
}

function normalizeBlockedHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, "");
}

function isLoopbackHostname(hostname: string): boolean {
  const host = normalizeBlockedHostname(hostname);
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "::ffff:127.0.0.1" ||
    host === "[::ffff:127.0.0.1]" ||
    host === "::ffff:7f00:1" ||
    host === "[::ffff:7f00:1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

function normalizedPort(url: URL): string {
  if (url.port) return url.port;
  if (url.protocol === "https:") return "443";
  if (url.protocol === "http:") return "80";
  return "";
}

function matchesBlockedOrigin(candidateUrl: string, blockedUrls: readonly URL[]): boolean {
  if (blockedUrls.length === 0) return false;
  let candidate: URL;
  try {
    candidate = new URL(candidateUrl);
  } catch {
    return false;
  }
  const candHost = normalizeBlockedHostname(candidate.hostname);
  const candPort = normalizedPort(candidate);
  for (const blocked of blockedUrls) {
    if (candidate.protocol !== blocked.protocol) continue;
    if (candPort !== normalizedPort(blocked)) continue;
    const blockedHost = normalizeBlockedHostname(blocked.hostname);
    if (candHost === blockedHost) return true;
    if (isLoopbackHostname(candHost) && isLoopbackHostname(blockedHost)) return true;
  }
  return false;
}

type ToolSchemaDef = (typeof AGENT_TOOLS)[number];

const validateMcpToolArgs = (tool: ToolSchemaDef, args: Record<string, unknown>): string | null => {
  if ("required" in tool) {
    for (const req of tool.required) {
      if (args[req] === undefined || args[req] === null) {
        return `Missing required argument "${req}" for tool "${tool.name}"`;
      }
    }
  }
  const inputProps: Record<string, { readonly type: string; readonly enum?: readonly string[] }> =
    "input" in tool
      ? (tool.input as Record<string, { readonly type: string; readonly enum?: readonly string[] }>)
      : {};
  const allowedProps: Record<string, { readonly type: string; readonly enum?: readonly string[] }> =
    {
      ...inputProps,
      tabId: { type: "number" },
      connection: { type: "string" },
    };
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const prop = allowedProps[key];
    if (!Object.hasOwn(allowedProps, key) || !prop)
      return `Unknown argument "${key}" for tool "${tool.name}"`;
    if (prop.type === "string") {
      if (typeof value !== "string") return `Argument "${key}" must be a string`;
      if (prop.enum && !prop.enum.includes(value)) {
        return `Argument "${key}" must be one of: ${prop.enum.join(", ")}`;
      }
    } else if (prop.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return `Argument "${key}" must be a finite number`;
      }
    } else if (prop.type === "boolean") {
      if (typeof value !== "boolean") return `Argument "${key}" must be a boolean`;
    } else if (prop.type === "array") {
      if (!Array.isArray(value)) return `Argument "${key}" must be an array`;
      if (key === "values" && value.some((entry) => typeof entry !== "string")) {
        return 'Each entry in "values" must be a string';
      }
      if (
        key === "modifiers" &&
        value.some((entry) => !["Alt", "Control", "Meta", "Shift"].includes(entry))
      ) {
        return "Each modifier must be Alt, Control, Meta, or Shift";
      }
      if (key === "files") {
        for (const item of value) {
          const rec = asRecord(item);
          if (!rec || typeof rec.name !== "string" || typeof rec.dataBase64 !== "string") {
            return `Each entry in "files" must include string "name" and "dataBase64"`;
          }
          if (rec.mimeType !== undefined && typeof rec.mimeType !== "string") {
            return 'File "mimeType" must be a string';
          }
        }
      }
    }
  }
  return null;
};

export const makeBrowserBridge = (
  config: BrowserBridgeConfig = {},
): Effect.Effect<BrowserBridgeService> =>
  Effect.gen(function* () {
    const sessionTtlMs = config.sessionTtlMs ?? SESSION_TTL_MS;
    const pickupTimeoutMs = config.pickupTimeoutMs ?? PICKUP_TIMEOUT_MS;
    const maxResultJsonBytes = config.maxResultJsonBytes ?? MAX_RESULT_JSON_BYTES;
    const maxSessionsPerCredential =
      config.maxSessionsPerCredential ?? DEFAULT_MAX_SESSIONS_PER_CREDENTIAL;
    const maxPendingPerSession = config.maxPendingPerSession ?? DEFAULT_MAX_PENDING_PER_SESSION;
    const unauthorizedMessage = config.unauthorizedMessage ?? DEFAULT_UNAUTHORIZED_MESSAGE;
    const disconnectedStore = config.disconnectedStore;
    const onSessionOpened = config.onSessionOpened;
    const blockedOrigins: URL[] = [];
    for (const origin of config.blockedOrigins ?? []) {
      try {
        blockedOrigins.push(new URL(origin));
      } catch {
        void 0;
      }
    }

    const initialDisconnectedInstances = new Map<
      string,
      { readonly credentialKey: string; readonly disconnectedAt: number }
    >();
    if (disconnectedStore !== undefined) {
      try {
        for (const record of disconnectedStore.load()) {
          if (
            typeof record.key === "string" &&
            typeof record.credentialKey === "string" &&
            typeof record.disconnectedAt === "number"
          ) {
            initialDisconnectedInstances.set(record.key, {
              credentialKey: record.credentialKey,
              disconnectedAt: record.disconnectedAt,
            });
          }
        }
      } catch {
        void 0;
      }
    }

    const sessionsRef = yield* Ref.make<ReadonlyMap<string, BridgeSession>>(new Map());
    const disconnectedRef = yield* Ref.make<
      ReadonlyMap<string, { readonly credentialKey: string; readonly disconnectedAt: number }>
    >(new Map());
    const disconnectedInstancesRef = yield* Ref.make<
      ReadonlyMap<string, { readonly credentialKey: string; readonly disconnectedAt: number }>
    >(initialDisconnectedInstances);
    const replacedSessionsRef = yield* Ref.make<
      ReadonlyMap<
        string,
        { readonly userId: string; readonly organizationId?: string; readonly instanceId: string }
      >
    >(new Map());
    const mcpSessionsRef = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
    const activeMcpCallsRef = yield* Ref.make<
      ReadonlyMap<string, Fiber.Fiber<BrowserToolCallOutcome, never> | null>
    >(new Map());
    const openLock = yield* Semaphore.make(1);
    const idSeqRef = yield* Ref.make(0);

    const persistDisconnectedInstances = (
      entries: ReadonlyMap<
        string,
        { readonly credentialKey: string; readonly disconnectedAt: number }
      >,
    ): Effect.Effect<boolean> => {
      if (disconnectedStore === undefined) return Effect.succeed(true);
      return Effect.sync(() => {
        const records: DisconnectedInstanceRecord[] = [];
        for (const [key, entry] of entries) {
          records.push({
            key,
            credentialKey: entry.credentialKey,
            disconnectedAt: entry.disconnectedAt,
          });
        }
        try {
          disconnectedStore.save(records);
          return true;
        } catch {
          return false;
        }
      });
    };

    const newId = (prefix: string) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const seq = yield* Ref.updateAndGet(idSeqRef, (n) => n + 1);
        const entropy = Math.random().toString(36).slice(2, 8);
        return `${prefix}_${now.toString(36)}_${seq.toString(36)}${entropy}`;
      });

    const clearTimer = (job: BridgeJob): Effect.Effect<void> => {
      const fiber = job.timerFiber;
      job.timerFiber = undefined;
      return fiber === undefined ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.ignore);
    };

    const settleJob = (
      job: BridgeJob,
      outcome: BrowserToolCallOutcome,
      fromTimer = false,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (fromTimer) {
          job.timerFiber = undefined;
        }
        yield* Deferred.succeed(job.deferred, outcome);
        if (!fromTimer) {
          yield* clearTimer(job);
        }
      });

    const drop = (
      id: string,
      reason: string,
      closeCode: number = PUSH_CLOSE_NORMAL,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const session = yield* Ref.modify(sessionsRef, (sessions) => {
          const found = sessions.get(id);
          if (!found) return [undefined, sessions] as const;
          const next = new Map(sessions);
          next.delete(id);
          return [found, next] as const;
        });
        if (!session) return;
        const push = session.push;
        session.push = undefined;
        if (push?.onClose !== undefined) {
          try {
            push.onClose(closeCode, reason);
          } catch {
            void 0;
          }
        }
        const pending = session.pending.splice(0, session.pending.length);
        const inflight = Array.from(session.inflight.values());
        session.inflight.clear();
        const waiters = session.waiters.splice(0, session.waiters.length);
        for (const job of pending) {
          yield* settleJob(job, { ok: false, error: reason });
        }
        for (const job of inflight) {
          yield* settleJob(job, { ok: false, error: reason });
        }
        for (const waiter of waiters) {
          yield* Deferred.succeed(waiter.deferred, []);
        }
      });

    const gc: Effect.Effect<void> = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const sessions = yield* Ref.get(sessionsRef);
      const expired: string[] = [];
      for (const [id, session] of sessions) {
        if (session.push !== undefined) continue;
        const ttl = session.refreshing ? Math.min(sessionTtlMs, pickupTimeoutMs) : sessionTtlMs;
        if (now - session.lastSeenAt > ttl) expired.push(id);
      }
      for (const id of expired) {
        yield* drop(id, "session expired");
      }
      yield* Ref.update(disconnectedRef, (entries) => {
        let changed = false;
        const next = new Map(entries);
        for (const [id, entry] of next) {
          if (now - entry.disconnectedAt > sessionTtlMs) {
            next.delete(id);
            changed = true;
          }
        }
        return changed ? next : entries;
      });
    });

    const touch = (session: BridgeSession): Effect.Effect<void> =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        session.lastSeenAt = now;
      });

    const listWhere = (
      match: (session: BridgeSession) => boolean,
    ): Effect.Effect<ReadonlyArray<BridgeSession>> =>
      Effect.gen(function* () {
        yield* gc;
        const sessions = yield* Ref.get(sessionsRef);
        return Array.from(sessions.values()).filter(match);
      });

    const armPending = (session: BridgeSession): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (session.inflight.size > 0) {
          for (const job of session.pending) {
            yield* clearTimer(job);
          }
          return;
        }
        for (const job of session.pending) {
          if (job.timerFiber !== undefined) continue;
          job.timerFiber = yield* Effect.forkDetach(
            Effect.sleep(Duration.millis(pickupTimeoutMs)).pipe(
              Effect.andThen(
                Effect.gen(function* () {
                  if (!session.pending.some((item) => item.id === job.id)) return;
                  yield* release(
                    session,
                    job,
                    {
                      ok: false,
                      error: `browser tool timeout after ${pickupTimeoutMs}ms (${job.tool})`,
                    },
                    true,
                  );
                }),
              ),
            ),
          );
        }
      });

    const release = (
      session: BridgeSession,
      job: BridgeJob,
      outcome: BrowserToolCallOutcome,
      fromTimer = false,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        session.inflight.delete(job.id);
        session.pending = session.pending.filter((item) => item.id !== job.id);
        yield* settleJob(job, outcome, fromTimer);
        yield* notify(session);
        yield* armPending(session);
      });

    const deliver = (session: BridgeSession, job: BridgeJob): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* clearTimer(job);
        job.delivered = true;
        session.inflight.set(job.id, job);
        yield* armPending(session);
        job.timerFiber = yield* Effect.forkDetach(
          Effect.sleep(Duration.millis(job.executionMs)).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (!session.inflight.has(job.id)) return;
                yield* release(
                  session,
                  job,
                  {
                    ok: false,
                    error: `browser tool timeout after ${job.executionMs}ms (${job.tool})`,
                  },
                  true,
                );
              }),
            ),
          ),
        );
      });

    const drain = (session: BridgeSession) =>
      Effect.gen(function* () {
        if (session.inflight.size > 0) return [];
        const next = session.pending.shift();
        if (!next) return [];
        yield* deliver(session, next);
        return [wireJob(next)];
      });

    const pushNext = (session: BridgeSession): Effect.Effect<void> =>
      Effect.gen(function* () {
        const push = session.push;
        if (push === undefined || session.refreshing || session.inflight.size > 0) return;
        const next = session.pending.shift();
        if (!next) return;
        yield* deliver(session, next);
        let sent = false;
        try {
          sent = !session.refreshing && session.push === push && push.sendJob(wireJob(next));
        } catch {
          sent = false;
        }
        if (sent) return;
        yield* clearTimer(next);
        session.inflight.delete(next.id);
        next.delivered = false;
        session.pending.unshift(next);
        if (session.refreshing || session.push !== push) {
          yield* notify(session);
          yield* armPending(session);
          return;
        }
        session.push = undefined;
        if (session.pushBacked === true && session.waiters.length === 0) {
          yield* drop(session.id, "browser websocket send failed");
          return;
        }
        yield* armPending(session);
      });

    const notify = (session: BridgeSession): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (session.push !== undefined) {
          yield* pushNext(session);
          if (session.push !== undefined) return;
        }
        if (
          session.inflight.size > 0 ||
          session.waiters.length === 0 ||
          session.pending.length === 0
        ) {
          return;
        }
        const waiter = session.waiters.shift();
        if (!waiter) return;
        const next = session.pending.shift();
        if (!next) return;
        yield* deliver(session, next);
        const won = yield* Deferred.succeed(waiter.deferred, [next]);
        if (!won) {
          yield* clearTimer(next);
          session.inflight.delete(next.id);
          next.delivered = false;
          session.pending.unshift(next);
          yield* notify(session);
        }
      });

    const allocate = (
      principal: BridgePrincipal,
      identity: { browser?: string; label?: string; requested?: string },
    ): Effect.Effect<string> =>
      Effect.gen(function* () {
        const sessions = yield* Ref.get(sessionsRef);
        const taken = new Set(
          Array.from(sessions.values())
            .filter((session) => sameCredential(session, principal))
            .map((session) => session.connectionName),
        );
        const preferred = preferredName(identity);
        if (!taken.has(preferred)) return preferred;
        const base = slug(
          identity.label ||
            (identity.requested && slug(identity.requested) !== DEFAULT_CONNECTION
              ? identity.requested
              : undefined) ||
            identity.browser ||
            (preferred === DEFAULT_CONNECTION ? "chrome" : preferred),
        );
        if (!taken.has(base)) return base;
        for (let n = 2; n < 100; n += 1) {
          const candidate = `${base}${n}`;
          if (!taken.has(candidate)) return candidate;
        }
        const now = yield* Clock.currentTimeMillis;
        return `${base}${now.toString(36)}`;
      });

    const openSession = (
      principal: BridgePrincipal,
      body: Record<string, unknown> | null,
    ): Effect.Effect<
      | { readonly ok: true; readonly session: BridgeSession }
      | {
          readonly ok: false;
          readonly status: 400 | 410 | 429 | 503;
          readonly error: string;
          readonly code?: string;
        }
    > =>
      openLock.withPermits(1)(
        Effect.gen(function* () {
          yield* gc;
          const initialSessions = yield* Ref.get(sessionsRef);
          const client = asRecord(body?.client);
          const connection = asRecord(body?.connection);
          const instanceId = readString(client?.instanceId);
          if (instanceId !== undefined && instanceId.length > MAX_INSTANCE_ID_LENGTH) {
            return {
              ok: false as const,
              status: 400 as const,
              error: `instanceId exceeds ${MAX_INSTANCE_ID_LENGTH} characters`,
            };
          }
          const reason = readString(body?.reason);
          const credentialKey = `${principal.userId}\0${principal.organizationId ?? ""}`;
          const instanceKey = instanceId ? `${credentialKey}\0${instanceId}` : undefined;
          if (instanceKey !== undefined) {
            const revokedInstances = yield* Ref.get(disconnectedInstancesRef);
            if (revokedInstances.has(instanceKey)) {
              if (reason !== "manual") {
                return {
                  ok: false as const,
                  status: 410 as const,
                  code: "session_disconnected",
                  error: "Disconnected from Executor dashboard.",
                };
              }
              const nextDisconnected = new Map(revokedInstances);
              nextDisconnected.delete(instanceKey);
              const saved = yield* persistDisconnectedInstances(nextDisconnected);
              if (!saved) {
                return {
                  ok: false as const,
                  status: 503 as const,
                  error: "Could not save browser connection state. Try again.",
                };
              }
              yield* Ref.set(disconnectedInstancesRef, nextDisconnected);
            }
          }
          const rawBrowser = readString(client?.browser);
          const browser = rawBrowser ? rawBrowser.slice(0, MAX_CLIENT_FIELD_LENGTH) : undefined;
          const rawLabel = readString(client?.label);
          const label = rawLabel ? rawLabel.slice(0, MAX_CLIENT_FIELD_LENGTH) : undefined;
          const requested = readString(connection?.name);
          let connectionName: string | undefined;
          const replacing: string[] = [];
          for (const [id, session] of initialSessions) {
            if (!sameCredential(session, principal)) continue;
            const same = instanceId ? session.instanceId === instanceId : !session.instanceId;
            if (!same) continue;
            if (
              instanceId &&
              reason === "auto" &&
              session.refreshing &&
              session.inflight.size === 0
            ) {
              session.push?.onClose?.(PUSH_CLOSE_NORMAL, "session refreshed");
              session.push = undefined;
              session.pushBacked = false;
              session.capabilities = body?.capabilities ?? session.capabilities;
              yield* touch(session);
              return { ok: true as const, session };
            }
            const upgradingDefault =
              requested !== undefined &&
              requested !== session.connectionName &&
              (session.connectionName === DEFAULT_CONNECTION ||
                (session.clientLabel === undefined &&
                  LEGACY_DEFAULT_CONNECTION_RE.test(session.connectionName)));
            if (label === session.clientLabel && !upgradingDefault) {
              connectionName ??= session.connectionName;
            }
            replacing.push(id);
          }
          for (const id of replacing) {
            if (instanceId) {
              yield* Ref.update(replacedSessionsRef, (entries) => {
                const next = new Map(entries);
                next.set(id, {
                  userId: principal.userId,
                  ...(principal.organizationId ? { organizationId: principal.organizationId } : {}),
                  instanceId,
                });
                while (next.size > 256) {
                  const oldest = next.keys().next().value;
                  if (oldest === undefined) break;
                  next.delete(oldest);
                }
                return next;
              });
            }
            yield* drop(id, "session replaced");
          }
          const currentSessions = yield* Ref.get(sessionsRef);
          const remainingForCredential = Array.from(currentSessions.values()).filter((session) =>
            sameCredential(session, principal),
          ).length;
          if (remainingForCredential >= maxSessionsPerCredential) {
            return {
              ok: false as const,
              status: 429 as const,
              error: "Too many connected browsers for this credential.",
            };
          }
          const shownLabel = label || browser;
          connectionName ??= yield* allocate(principal, {
            ...(browser ? { browser } : {}),
            ...(label ? { label } : {}),
            ...(requested ? { requested } : {}),
          });
          const now = yield* Clock.currentTimeMillis;
          const organizationId = principal.organizationId;
          const session: BridgeSession = {
            id: yield* newId("bbs"),
            userId: principal.userId,
            ...(organizationId ? { organizationId } : {}),
            kind: readString(body?.kind) || "chrome-extension",
            transport: readString(body?.transport) || "reverse-longpoll",
            ...(client ? { client } : {}),
            ...(body?.capabilities !== undefined ? { capabilities: body.capabilities } : {}),
            ...(connection ? { connection } : {}),
            ...(instanceId ? { instanceId } : {}),
            ...(browser ? { browser } : {}),
            ...(label ? { clientLabel: label } : {}),
            ...(shownLabel ? { label: shownLabel } : {}),
            connectionName,
            createdAt: now,
            lastSeenAt: now,
            pending: [],
            inflight: new Map(),
            waiters: [],
          };
          yield* Ref.update(sessionsRef, (sessions) => {
            const next = new Map(sessions);
            next.set(session.id, session);
            return next;
          });
          return { ok: true as const, session };
        }),
      );

    const takeJobs = (
      sessionId: string,
      principal: BridgePrincipal,
      waitMs: number,
    ): Effect.Effect<
      | { readonly ok: true; readonly jobs: ReturnType<typeof wireJob>[] }
      | {
          readonly ok: false;
          readonly status: 404 | 410;
          readonly code?: "session_disconnected";
          readonly error: string;
        }
    > =>
      Effect.gen(function* () {
        const sessions = yield* Ref.get(sessionsRef);
        const session = sessions.get(sessionId);
        if (!session || !sameCredential(session, principal)) {
          const disconnected = yield* Ref.get(disconnectedRef);
          if (disconnected.has(sessionId)) {
            return {
              ok: false as const,
              status: 410 as const,
              code: "session_disconnected" as const,
              error: "Disconnected from Executor dashboard.",
            };
          }
          return { ok: false as const, status: 404 as const, error: "session not found" };
        }
        yield* touch(session);
        if (session.refreshing && !session.push) session.refreshing = false;
        if (session.waiters.length > 0) {
          const staleWaiters = session.waiters.splice(0, session.waiters.length);
          for (const stale of staleWaiters) {
            yield* Deferred.succeed(stale.deferred, []);
          }
        }
        if (session.inflight.size === 0 && session.pending.length > 0) {
          return { ok: true as const, jobs: yield* drain(session) };
        }
        const ms = Math.min(Math.max(waitMs, 0), 30_000);
        if (ms === 0) return { ok: true as const, jobs: [] };

        const waiter: SessionWaiter = {
          deferred: yield* Deferred.make<ReadonlyArray<BridgeJob>>(),
        };
        session.waiters.push(waiter);
        const maybeBatch = yield* Deferred.await(waiter.deferred).pipe(
          Effect.timeoutOption(Duration.millis(ms)),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              session.waiters = session.waiters.filter((entry) => entry !== waiter);
              const wonEmpty = yield* Deferred.succeed(waiter.deferred, []);
              if (!wonEmpty) {
                const orphaned = yield* Deferred.await(waiter.deferred);
                for (let index = orphaned.length - 1; index >= 0; index -= 1) {
                  const job = orphaned[index];
                  if (!job || !session.inflight.has(job.id)) continue;
                  yield* clearTimer(job);
                  session.inflight.delete(job.id);
                  job.delivered = false;
                  const done = yield* Deferred.isDone(job.deferred);
                  if (!done) {
                    session.pending.unshift(job);
                  }
                }
                if (orphaned.length > 0) {
                  yield* notify(session);
                  yield* armPending(session);
                }
              }
            }),
          ),
        );
        if (Option.isSome(maybeBatch)) {
          return { ok: true as const, jobs: maybeBatch.value.map(wireJob) };
        }
        session.waiters = session.waiters.filter((entry) => entry !== waiter);
        const wonEmpty = yield* Deferred.succeed(waiter.deferred, []);
        if (!wonEmpty) {
          const lateBatch = yield* Deferred.await(waiter.deferred);
          return { ok: true as const, jobs: lateBatch.map(wireJob) };
        }
        return { ok: true as const, jobs: [] };
      });

    const failOversizedJob = (
      sessionId: string,
      principal: BridgePrincipal,
      jobId: string,
      bytes: number,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const sessions = yield* Ref.get(sessionsRef);
        const session = sessions.get(sessionId);
        if (!session || !sameCredential(session, principal)) return;
        yield* touch(session);
        const job =
          session.inflight.get(jobId) ?? session.pending.find((item) => item.id === jobId);
        if (!job) return;
        yield* release(session, job, {
          ok: false,
          error: `browser tool result too large (${bytes} bytes)`,
        });
      });

    const postResult = (
      sessionId: string,
      principal: BridgePrincipal,
      jobId: string,
      result: unknown,
    ): Effect.Effect<{ readonly ok: true } | { readonly ok: false; readonly error: string }> =>
      Effect.gen(function* () {
        const sessions = yield* Ref.get(sessionsRef);
        const session = sessions.get(sessionId);
        if (!session || !sameCredential(session, principal)) {
          return { ok: false as const, error: "session not found" };
        }
        yield* touch(session);
        const encodedResult = JSON.stringify(result ?? null);
        if (encodedResult === undefined) {
          return { ok: false as const, error: "result is not JSON" };
        }
        const encodedBytes = utf8Encoder.encode(encodedResult).byteLength;
        if (encodedBytes > maxResultJsonBytes) {
          const job = session.inflight.get(jobId);
          if (!job) return { ok: false as const, error: "job not found" };
          yield* release(session, job, {
            ok: false,
            error: `browser tool result too large (${encodedBytes} bytes)`,
          });
          return { ok: true as const };
        }
        const job =
          session.inflight.get(jobId) ?? session.pending.find((item) => item.id === jobId);
        if (!job) return { ok: false as const, error: "job not found" };
        yield* release(session, job, { ok: true, result });
        return { ok: true as const };
      });

    const sessionForCall = (
      principal: BridgePrincipal,
      sessionId?: string,
      connection?: string,
    ): Effect.Effect<BridgeSession | undefined> =>
      Effect.gen(function* () {
        yield* gc;
        const sessions = yield* Ref.get(sessionsRef);
        if (sessionId) {
          const session = sessions.get(sessionId);
          return session && sameCredential(session, principal) ? session : undefined;
        }
        const live = Array.from(sessions.values()).filter((session) =>
          sameCredential(session, principal),
        );
        if (connection) return live.find((session) => session.connectionName === connection);
        return live.length === 1 ? live[0] : undefined;
      });

    const callTool = (input: BrowserToolCallInput): Effect.Effect<BrowserToolCallOutcome> =>
      Effect.gen(function* () {
        if (
          (input.tool === "navigate" || input.tool === "tabs.open") &&
          blockedOrigins.length > 0 &&
          typeof input.args?.url === "string" &&
          matchesBlockedOrigin(input.args.url, blockedOrigins)
        ) {
          return {
            ok: false as const,
            error: "Browser tools cannot navigate to the Executor server itself.",
          };
        }
        const session = yield* sessionForCall(input.principal, input.sessionId, input.connection);
        if (!session) {
          const live = yield* listWhere((item) => sameCredential(item, input.principal));
          const error =
            input.connection && live.length > 0
              ? `Browser "${input.connection}" is not connected (connected: ${live.map((item) => item.connectionName).join(", ")}).`
              : live.length > 1
                ? `Multiple browsers are connected (${live.map((item) => item.connectionName).join(", ")}). Name which one.`
                : "No browser is connected. Open Executor Browser and connect.";
          return { ok: false as const, error };
        }
        if (
          !input.sessionId &&
          !input.connection &&
          config.isAnotherBrowserRefreshing?.(
            input.principal,
            session.instanceId,
            yield* Clock.currentTimeMillis,
          )
        ) {
          return {
            ok: false as const,
            error:
              "Another browser is reconnecting. Specify a connection or wait for it to reconnect.",
          };
        }
        if (session.pending.length >= maxPendingPerSession) {
          return {
            ok: false as const,
            error: "Too many queued browser tool calls for this session.",
          };
        }
        const executionMs = input.timeoutMs ?? browserCallTimeoutMs(input.tool, input.args);
        const now = yield* Clock.currentTimeMillis;
        const job: BridgeJob = {
          id: yield* newId("job"),
          tool: input.tool,
          args: input.args ?? {},
          createdAt: now,
          executionMs,
          delivered: false,
          timerFiber: undefined,
          deferred: yield* Deferred.make<BrowserToolCallOutcome>(),
          ...(input.caller ? { caller: input.caller } : {}),
        };
        session.pending.push(job);
        yield* notify(session);
        yield* armPending(session);
        return yield* Deferred.await(job.deferred).pipe(
          Effect.onInterrupt(() =>
            job.delivered
              ? Deferred.succeed(job.deferred, {
                  ok: false,
                  error: "browser tool call cancelled",
                }).pipe(Effect.asVoid)
              : release(session, job, { ok: false, error: "browser tool call cancelled" }),
          ),
        );
      });

    const handleMcp = (request: Request, principal: BridgePrincipal): Effect.Effect<Response> =>
      Effect.gen(function* () {
        if (!sameOriginBrowserMutation(request, config.allowedOrigins)) {
          return json(
            { error: "Cross-origin MCP request is not allowed.", code: "forbidden" },
            403,
          );
        }
        const protocolHeader = request.headers.get("mcp-protocol-version");
        if (protocolHeader !== null && !MCP_VERSIONS.has(protocolHeader)) {
          return json(
            {
              error: `Unsupported MCP-Protocol-Version: ${protocolHeader}`,
              code: "unsupported_protocol_version",
            },
            400,
          );
        }
        const read = yield* readBoundedJson(request, MAX_MCP_BODY_BYTES);
        if (!read.ok) {
          if (read.reason === "too-large") {
            return json({ error: `MCP request body too large (${read.bytes} bytes)` }, 413);
          }
          return json(
            { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
            400,
          );
        }
        const body = asRecord(read.value);
        const id = mcpRequestId(body);
        const method = readString(body?.method) || "";
        const params = asRecord(body?.params) ?? {};
        const principalKey = `${principal.userId}\0${principal.organizationId ?? ""}`;
        const mcpSessionId = request.headers.get("mcp-session-id") ?? "";
        const scopeKey = `${principalKey}\0${mcpSessionId}`;
        const hasValidMcpSession =
          mcpSessionId.length > 0 &&
          (yield* Ref.get(mcpSessionsRef)).get(mcpSessionId) === principalKey;
        if (method !== "initialize" && mcpSessionId.length > 0 && !hasValidMcpSession) {
          return json({ error: "MCP session not found" }, 404);
        }
        if (method === "notifications/cancelled") {
          const targetId = params.requestId;
          if (
            hasValidMcpSession &&
            (typeof targetId === "string" || typeof targetId === "number")
          ) {
            const callKey = `${scopeKey}\0${typeof targetId}:${String(targetId)}`;
            const fiber = yield* Ref.modify(activeMcpCallsRef, (calls) => {
              const found = calls.get(callKey);
              if (found === undefined) return [undefined, calls] as const;
              const next = new Map(calls);
              next.delete(callKey);
              return [found, next] as const;
            });
            if (fiber !== undefined && fiber !== null) {
              yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
            }
          }
          return new Response(null, { status: 202 });
        }
        if (
          id === undefined ||
          method === "notifications/initialized" ||
          method === "initialized"
        ) {
          return new Response(null, { status: 202 });
        }
        if (method === "ping") {
          return json({ jsonrpc: "2.0", id, result: {} });
        }
        if (method === "initialize") {
          const issuedSessionId = hasValidMcpSession ? mcpSessionId : yield* newId("mcp");
          yield* Ref.update(mcpSessionsRef, (entries) => {
            const next = new Map(entries);
            next.delete(issuedSessionId);
            next.set(issuedSessionId, principalKey);
            while (next.size > 2048) {
              const oldest = next.keys().next().value;
              if (oldest === undefined) break;
              next.delete(oldest);
            }
            return next;
          });
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              result: {
                protocolVersion: mcpProtocolVersion(readString(params.protocolVersion)),
                capabilities: { tools: {} },
                serverInfo: {
                  name: "executor-browser",
                  title: "Executor Browser",
                  version: "2",
                },
                instructions:
                  'Control connected Chrome tabs. Pass connection (for example "chrome-linux") when more than one browser is connected.',
              },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "cache-control": "no-store",
                "mcp-session-id": issuedSessionId,
              },
            },
          );
        }
        if (method === "tools/list") {
          return json({
            jsonrpc: "2.0",
            id,
            result: {
              tools: AGENT_TOOLS.map((tool) => ({
                name: tool.name,
                description: tool.description,
                annotations: tool.annotations,
                inputSchema: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    ...("input" in tool ? tool.input : {}),
                    tabId: { type: "number" },
                    connection: { type: "string" },
                  },
                  ...("required" in tool ? { required: tool.required } : {}),
                },
              })),
            },
          });
        }
        if (method === "tools/call") {
          const name = readString(params.name);
          if (!name) {
            return json({
              jsonrpc: "2.0",
              id,
              error: { code: -32602, message: "tool name required" },
            });
          }
          const matchedTool = AGENT_TOOLS.find((tool) => tool.name === name);
          if (!matchedTool) {
            return json({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32602,
                message: `Unknown browser tool "${name}". Use a short tool name and pass connection to choose the browser.`,
              },
            });
          }
          if (params.arguments !== undefined && asRecord(params.arguments) === undefined) {
            return json({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32602,
                message: "arguments must be a JSON object",
              },
            });
          }
          const args = asRecord(params.arguments) ?? {};
          const validationError = validateMcpToolArgs(matchedTool, args);
          if (validationError !== null) {
            return json({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32602,
                message: validationError,
              },
            });
          }
          const connection = readString(args.connection);
          const toolArgs = { ...args };
          delete toolArgs.connection;
          const callKey =
            hasValidMcpSession && id !== null ? `${scopeKey}\0${typeof id}:${String(id)}` : null;
          if (callKey !== null) {
            const reserved = yield* Ref.modify(activeMcpCallsRef, (calls) => {
              if (calls.has(callKey)) return [false, calls] as const;
              const next = new Map(calls);
              next.set(callKey, null);
              return [true, next] as const;
            });
            if (!reserved) {
              return json({
                jsonrpc: "2.0",
                id,
                error: {
                  code: -32600,
                  message: "Duplicate in-flight request id for this MCP session",
                },
              });
            }
          }
          const callFiber = yield* Effect.forkChild(
            callTool({
              principal,
              tool: name,
              args: toolArgs,
              ...(connection ? { connection } : {}),
              caller: { name: "mcp", principal: principal.userId },
            }),
          );
          if (callKey !== null) {
            const cancelledBeforeBind = yield* Ref.modify(activeMcpCallsRef, (calls) => {
              if (!calls.has(callKey)) return [true, calls] as const;
              const next = new Map(calls);
              next.set(callKey, callFiber);
              return [false, next] as const;
            });
            if (cancelledBeforeBind) {
              yield* Fiber.interrupt(callFiber).pipe(Effect.ignore);
            }
          }
          const exit = yield* Fiber.await(callFiber).pipe(
            Effect.onInterrupt(() => Fiber.interrupt(callFiber)),
            Effect.ensuring(
              callKey !== null
                ? Ref.update(activeMcpCallsRef, (calls) => {
                    if (calls.get(callKey) !== callFiber) return calls;
                    const next = new Map(calls);
                    next.delete(callKey);
                    return next;
                  })
                : Effect.void,
            ),
          );
          const result: BrowserToolCallOutcome =
            exit._tag === "Success"
              ? exit.value
              : { ok: false as const, error: "Request cancelled" };
          return json({
            jsonrpc: "2.0",
            id,
            result: result.ok ? mcpResult(result.result) : mcpFailure(result.error),
          });
        }
        return json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `unknown method ${method}` },
        });
      });

    const ownedSession = (
      sessionId: string,
      principal: BridgePrincipal,
    ): Effect.Effect<BridgeSession | undefined> =>
      Effect.map(Ref.get(sessionsRef), (sessions) => {
        const session = sessions.get(sessionId);
        return session && sameCredential(session, principal) ? session : undefined;
      });

    const updateCapabilities = (
      sessionId: string,
      principal: BridgePrincipal,
      capabilities: unknown,
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const session = yield* ownedSession(sessionId, principal);
        if (!session) return false;
        session.capabilities = capabilities;
        yield* touch(session);
        return true;
      });

    const bindPush = (
      sessionId: string,
      principal: BridgePrincipal,
      handlers: BridgePushHandlers,
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const session = yield* ownedSession(sessionId, principal);
        if (!session) return false;
        session.refreshing = false;
        session.push = handlers;
        session.pushBacked = true;
        yield* touch(session);
        yield* notify(session);
        return session.push === handlers;
      });

    const beginPushRefresh = (sessionId: string, principal: BridgePrincipal) =>
      Effect.gen(function* () {
        const session = yield* ownedSession(sessionId, principal);
        if (!session?.push || !session.instanceId) return false;
        session.refreshing = true;
        yield* touch(session);
        return true;
      });

    const unbindPush = (sessionId: string, principal: BridgePrincipal): Effect.Effect<void> =>
      Effect.gen(function* () {
        const session = yield* ownedSession(sessionId, principal);
        if (!session) return;
        session.push = undefined;
        if (session.refreshing) {
          yield* touch(session);
          yield* armPending(session);
          return;
        }
        if (session.pushBacked === true && session.waiters.length === 0) {
          yield* drop(sessionId, "browser disconnected");
          return;
        }
        yield* armPending(session);
      });

    const restoreSession = (snapshot: BrowserSessionSnapshot): Effect.Effect<boolean> =>
      openLock.withPermits(1)(
        Effect.gen(function* () {
          const { principal } = snapshot;
          const existing = (yield* Ref.get(sessionsRef)).get(snapshot.sessionId);
          if (existing !== undefined) return sameCredential(existing, principal);
          if (snapshot.instanceId !== undefined) {
            const instanceKey = `${principal.userId}\0${principal.organizationId ?? ""}\0${snapshot.instanceId}`;
            if ((yield* Ref.get(disconnectedInstancesRef)).has(instanceKey)) return false;
          }
          const shownLabel = snapshot.label || snapshot.browser;
          const session: BridgeSession = {
            id: snapshot.sessionId,
            userId: principal.userId,
            ...(principal.organizationId ? { organizationId: principal.organizationId } : {}),
            kind: "chrome-extension",
            transport: "reverse-longpoll",
            ...(snapshot.capabilities !== undefined ? { capabilities: snapshot.capabilities } : {}),
            ...(snapshot.instanceId ? { instanceId: snapshot.instanceId } : {}),
            ...(snapshot.browser ? { browser: snapshot.browser } : {}),
            ...(snapshot.label ? { clientLabel: snapshot.label } : {}),
            ...(shownLabel ? { label: shownLabel } : {}),
            connectionName: snapshot.connection,
            createdAt: snapshot.connectedAt,
            lastSeenAt: snapshot.lastSeenAt,
            pending: [],
            inflight: new Map(),
            waiters: [],
            pushBacked: true,
          };
          yield* Ref.update(sessionsRef, (sessions) => {
            const next = new Map(sessions);
            next.set(session.id, session);
            return next;
          });
          return true;
        }),
      );

    const snapshotSession = (
      sessionId: string,
      principal: BridgePrincipal,
    ): Effect.Effect<BrowserSessionSnapshot | undefined> =>
      Effect.map(ownedSession(sessionId, principal), (session) =>
        session === undefined
          ? undefined
          : {
              sessionId: session.id,
              principal: {
                userId: session.userId,
                ...(session.organizationId ? { organizationId: session.organizationId } : {}),
              },
              connection: session.connectionName,
              ...(session.browser ? { browser: session.browser } : {}),
              ...(session.clientLabel ? { label: session.clientLabel } : {}),
              ...(session.instanceId ? { instanceId: session.instanceId } : {}),
              ...(session.capabilities !== undefined ? { capabilities: session.capabilities } : {}),
              connectedAt: session.createdAt,
              lastSeenAt: session.lastSeenAt,
            },
      );

    const handle = (
      request: Request,
      principal: BridgePrincipal | null,
      refusal?: BridgeAuthRefusal,
    ): Effect.Effect<Response> =>
      Effect.gen(function* () {
        const url = new URL(request.url);
        let path = url.pathname;
        for (const marker of ["/api/browser-bridge", "/browser-bridge"]) {
          if (path === marker || path.startsWith(`${marker}/`)) {
            path = path.slice(marker.length) || "/";
            break;
          }
        }
        if (!principal) {
          if (refusal !== undefined) {
            return json({ error: refusal.error, code: refusal.code }, refusal.status);
          }
          return json({ error: unauthorizedMessage, code: "unauthorized" }, 401);
        }

        if (path === "/mcp" && request.method !== "POST") {
          return new Response(null, {
            status: 405,
            headers: { allow: "POST", "cache-control": "no-store" },
          });
        }
        if (path === "/mcp" && request.method === "POST") {
          return yield* handleMcp(request, principal);
        }
        if (path === "/session" && request.method === "POST") {
          const read = yield* readBoundedJson(request, MAX_SESSION_BODY_BYTES);
          if (!read.ok && read.reason === "too-large") {
            return json({ error: `session payload too large (${read.bytes} bytes)` }, 413);
          }
          const body = read.ok ? (asRecord(read.value) ?? null) : null;
          const opened = yield* openSession(principal, body);
          if (!opened.ok) {
            return json(
              { error: opened.error, ...(opened.code ? { code: opened.code } : {}) },
              opened.status,
            );
          }
          const { session } = opened;
          if (onSessionOpened !== undefined) {
            yield* onSessionOpened(principal).pipe(Effect.ignore, Effect.forkDetach);
          }
          return json({
            ...publicView(session),
            id: session.id,
            pollPath: `/api/browser-bridge/session/${session.id}/jobs`,
            resultPath: `/api/browser-bridge/session/${session.id}/result`,
            integration: "browser",
            connection: session.connectionName,
            address: toolAddress(session.connectionName),
            protectedOrigins: Array.from(new Set(blockedOrigins.map((item) => item.origin))),
          });
        }
        if (path === "/sessions" && request.method === "GET") {
          const matching = yield* listWhere((session) => sameCredential(session, principal));
          return json({ sessions: matching.map(publicView) });
        }
        const match = path.match(/^\/session\/([^/]+)(?:\/(jobs|result))?$/);
        if (!match) return json({ error: `unknown browser-bridge path ${path}` }, 404);
        let sessionId: string;
        try {
          sessionId = decodeURIComponent(match[1] ?? "");
        } catch {
          return json({ error: "invalid session id" }, 400);
        }
        const sub = match[2];
        const sessions = yield* Ref.get(sessionsRef);
        if (!sub && request.method === "DELETE") {
          const session = sessions.get(sessionId);
          if (!session || !sameCredential(session, principal)) {
            return json({ error: "session not found" }, 404);
          }
          yield* drop(sessionId, "session closed");
          return json({ ok: true });
        }
        if (!sub && request.method === "GET") {
          const session = sessions.get(sessionId);
          if (!session || !sameCredential(session, principal)) {
            return json({ error: "session not found" }, 404);
          }
          return json(publicView(session));
        }
        if (!sub && request.method === "PATCH") {
          const read = yield* readBoundedJson(request, MAX_CAPABILITIES_BODY_BYTES);
          if (!read.ok) {
            if (read.reason === "too-large") {
              return json({ error: `capabilities payload too large (${read.bytes} bytes)` }, 413);
            }
            return json({ error: "capabilities required" }, 400);
          }
          const body = asRecord(read.value);
          if (body?.capabilities === undefined) {
            return json({ error: "capabilities required" }, 400);
          }
          const updated = yield* updateCapabilities(sessionId, principal, body.capabilities);
          if (!updated) return json({ error: "session not found" }, 404);
          return json({ ok: true });
        }
        if (sub === "jobs" && request.method === "GET") {
          const waitMs = Number(url.searchParams.get("waitMs") || "25000");
          const taken = yield* takeJobs(
            sessionId,
            principal,
            Number.isFinite(waitMs) ? waitMs : 25000,
          );
          if (taken.ok) return json({ jobs: taken.jobs });
          return json(
            { error: taken.error, ...(taken.code ? { code: taken.code } : {}) },
            taken.status,
          );
        }
        if (sub === "result" && request.method === "POST") {
          const read = yield* readBoundedJson(
            request,
            maxResultJsonBytes + MAX_RESULT_ENVELOPE_OVERHEAD_BYTES,
          );
          if (!read.ok) {
            if (read.reason === "too-large") {
              const headerJobId =
                readString(request.headers.get(JOB_ID_HEADER)) ??
                readString(url.searchParams.get("jobId"));
              if (headerJobId) {
                yield* failOversizedJob(sessionId, principal, headerJobId, read.bytes);
              }
              return json(
                {
                  error: `browser tool result too large (${read.bytes} bytes)`,
                  code: "result_too_large",
                },
                413,
              );
            }
            return json({ error: "jobId required" }, 400);
          }
          const body = asRecord(read.value);
          const jobId = readString(body?.jobId);
          if (!jobId) return json({ error: "jobId required" }, 400);
          const posted = yield* postResult(sessionId, principal, jobId, body?.result);
          return posted.ok ? json({ ok: true }) : json({ error: posted.error }, 404);
        }
        return json({ error: `unknown browser-bridge path ${path}` }, 404);
      });

    const listPublic = (principal: BridgePrincipal): Effect.Effect<ReadonlyArray<PublicSession>> =>
      listWhere((session) => visibleTo(session, principal)).pipe(
        Effect.map((list) => list.map(publicView)),
      );

    const closeSession = (principal: BridgePrincipal, sessionId: string): Effect.Effect<boolean> =>
      openLock.withPermits(1)(
        Effect.gen(function* () {
          yield* gc;
          const sessions = yield* Ref.get(sessionsRef);
          let targetId = sessionId;
          let session = sessions.get(sessionId);
          let fallbackReplacement:
            | {
                readonly userId: string;
                readonly organizationId?: string;
                readonly instanceId: string;
              }
            | undefined;
          if (!session) {
            const replaced = (yield* Ref.get(replacedSessionsRef)).get(sessionId);
            if (
              replaced !== undefined &&
              replaced.userId === principal.userId &&
              (principal.organizationId === undefined ||
                replaced.organizationId === principal.organizationId)
            ) {
              fallbackReplacement = replaced;
              for (const [id, candidate] of sessions) {
                if (
                  candidate.userId === replaced.userId &&
                  candidate.organizationId === replaced.organizationId &&
                  candidate.instanceId === replaced.instanceId
                ) {
                  targetId = id;
                  session = candidate;
                  break;
                }
              }
            }
          }
          if (!session && !fallbackReplacement) return false;
          if (session && !visibleTo(session, principal)) return false;
          const now = yield* Clock.currentTimeMillis;
          const owner = session ?? fallbackReplacement!;
          const ownerUserId = owner.userId;
          const ownerOrgId = owner.organizationId;
          const ownerInstanceId = owner.instanceId;
          const credentialKey = `${ownerUserId}\0${ownerOrgId ?? ""}`;
          const idsToMark = new Set<string>([sessionId]);
          if (session) idsToMark.add(targetId);
          if (ownerInstanceId) {
            const instanceKey = `${credentialKey}\0${ownerInstanceId}`;
            const currentDisconnected = yield* Ref.get(disconnectedInstancesRef);
            const nextDisconnected = new Map(currentDisconnected);
            nextDisconnected.delete(instanceKey);
            nextDisconnected.set(instanceKey, { credentialKey, disconnectedAt: now });
            const sameCredential: string[] = [];
            for (const [key, entry] of nextDisconnected) {
              if (entry.credentialKey === credentialKey) sameCredential.push(key);
            }
            while (sameCredential.length > 64) {
              const oldestForUser = sameCredential.shift();
              if (oldestForUser === undefined) break;
              nextDisconnected.delete(oldestForUser);
            }
            while (nextDisconnected.size > 2048) {
              const oldest = nextDisconnected.keys().next().value;
              if (oldest === undefined) break;
              nextDisconnected.delete(oldest);
            }
            const persisted = yield* persistDisconnectedInstances(nextDisconnected);
            if (!persisted) {
              return yield* Effect.die(new Error("Could not persist browser disconnect marker"));
            }
            yield* Ref.set(disconnectedInstancesRef, nextDisconnected);
          }
          yield* Ref.update(disconnectedRef, (entries) => {
            const next = new Map(entries);
            for (const id of idsToMark) {
              next.delete(id);
              next.set(id, { credentialKey, disconnectedAt: now });
            }
            const sameCredential: string[] = [];
            for (const [id, entry] of next) {
              if (entry.credentialKey === credentialKey) sameCredential.push(id);
            }
            while (sameCredential.length > 64) {
              const oldestForUser = sameCredential.shift();
              if (oldestForUser === undefined) break;
              next.delete(oldestForUser);
            }
            while (next.size > 2048) {
              const oldest = next.keys().next().value;
              if (oldest === undefined) break;
              next.delete(oldest);
            }
            return next;
          });
          if (session) {
            yield* drop(targetId, "browser session disconnected", PUSH_CLOSE_DISCONNECTED);
          }
          return true;
        }),
      );

    const touchSession = (
      sessionId: string,
      principal: BridgePrincipal,
      at: number,
    ): Effect.Effect<void> =>
      Effect.map(ownedSession(sessionId, principal), (session) => {
        if (session !== undefined && at > session.lastSeenAt) {
          session.lastSeenAt = at;
        }
      });

    const hasInflight = (sessionId: string, principal: BridgePrincipal): Effect.Effect<boolean> =>
      Effect.map(ownedSession(sessionId, principal), (session) =>
        session === undefined ? false : session.inflight.size > 0,
      );

    const revokeSession = (
      principal: BridgePrincipal,
      sessionId: string,
      closeCode: number = PUSH_CLOSE_CREDENTIAL_REVOKED,
      reason = "credential_revoked",
    ): Effect.Effect<boolean> =>
      openLock.withPermits(1)(
        Effect.gen(function* () {
          const session = (yield* Ref.get(sessionsRef)).get(sessionId);
          if (!session || !sameCredential(session, principal)) return false;
          yield* drop(sessionId, reason, closeCode);
          return true;
        }),
      );

    const closeAll = (reason = "bridge closed"): Effect.Effect<void> =>
      Effect.gen(function* () {
        const sessions = yield* Ref.get(sessionsRef);
        for (const id of Array.from(sessions.keys())) {
          yield* drop(id, reason);
        }
      });

    return {
      handle,
      listPublic,
      callTool,
      closeSession,
      closeAll,
      bindPush,
      beginPushRefresh,
      unbindPush,
      restoreSession,
      snapshotSession,
      updateCapabilities,
      touchSession,
      hasInflight,
      revokeSession,
    } satisfies BrowserBridgeService;
  });

export const BrowserBridgeLive = (config?: BrowserBridgeConfig) =>
  Layer.effect(BrowserBridge, makeBrowserBridge(config));

export function createBridge(config?: BrowserBridgeConfig): SyncBrowserBridge {
  const service = Effect.runSync(makeBrowserBridge(config));
  return {
    handle: (request, principal, signal, refusal) => {
      const combined =
        signal === undefined
          ? request.signal
          : signal === request.signal
            ? signal
            : AbortSignal.any([signal, request.signal]);
      return Effect.runPromise(service.handle(request, principal, refusal), { signal: combined });
    },
    listPublic: (principal) => Effect.runSync(service.listPublic(principal)),
    callTool: (input) => Effect.runPromise(service.callTool(input)),
  };
}

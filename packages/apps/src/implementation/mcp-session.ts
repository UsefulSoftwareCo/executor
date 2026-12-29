import { Context, Effect, Schema } from "effect";

export const sessionTtlMs = 15 * 60 * 1_000;
const sessionCacheLimit = 256;

export const CachedMcpSession = Schema.Struct({
  sessionId: Schema.optionalKey(Schema.String),
  protocolVersion: Schema.String,
  stateless: Schema.Boolean,
  savedAt: Schema.Number,
});
export type CachedMcpSession = typeof CachedMcpSession.Type;

/**
 * Where a kept session also lives outside the isolate, by its {@link keptSessionDigest}, so a cold
 * isolate can reuse it.
 */
export interface McpSessionStore {
  readonly read: (digest: string) => CachedMcpSession | undefined;
  readonly save: (digest: string, session: CachedMcpSession) => Effect.Effect<void, unknown>;
  readonly clear: (digest: string) => Effect.Effect<void, unknown>;
}

export class McpSessionStoreService extends Context.Reference<McpSessionStore | undefined>(
  "@executor-js/apps/McpSessionStore",
  { defaultValue: () => undefined },
) {}

/**
 * The client session that made the current invocation, as the host names it (`CallerSession` in
 * the host protocol): one MCP client session of one member, say. Upstream MCP sessions are kept
 * between calls only under it, so state a server keeps per session (an active project, a browser
 * context) stays with the client session that set it. Without it nothing is kept.
 */
export class CallerSession extends Context.Reference<string | undefined>(
  "@executor-js/apps/CallerSession",
  { defaultValue: () => undefined },
) {}

export class AccountGenerations extends Context.Reference<ReadonlyMap<string, number>>(
  "@executor-js/apps/AccountGenerations",
  { defaultValue: () => new Map() },
) {}

const reusableSessions = new Map<string, CachedMcpSession>();

export const hasIsolateMcpSession = (digest: string, now: number) => {
  const entry = reusableSessions.get(digest);
  return entry !== undefined && now - entry.savedAt < sessionTtlMs;
};

export interface IsolateSessionLookup {
  readonly hit?: CachedMcpSession;
  readonly expired?: CachedMcpSession;
}

export const readIsolateSession = (digest: string, now: number): IsolateSessionLookup => {
  const entry = reusableSessions.get(digest);
  if (entry === undefined) return {};
  if (now - entry.savedAt >= sessionTtlMs) {
    reusableSessions.delete(digest);
    return { expired: entry };
  }
  reusableSessions.delete(digest);
  reusableSessions.set(digest, entry);
  return { hit: entry };
};

export const writeIsolateSession = (
  digest: string,
  session: CachedMcpSession,
): CachedMcpSession | undefined => {
  const previous = reusableSessions.get(digest);
  const displaced =
    previous !== undefined &&
    !previous.stateless &&
    previous.sessionId !== undefined &&
    previous.sessionId !== "" &&
    previous.sessionId !== session.sessionId
      ? previous
      : undefined;
  reusableSessions.delete(digest);
  reusableSessions.set(digest, session);
  if (reusableSessions.size > sessionCacheLimit) {
    const oldest = reusableSessions.keys().next();
    if (oldest.done !== true) reusableSessions.delete(oldest.value);
  }
  return displaced;
};

export const refreshIsolateSession = (
  digest: string,
  expected: CachedMcpSession,
  next: CachedMcpSession,
): boolean => {
  const current = reusableSessions.get(digest);
  if (
    current === undefined ||
    current.sessionId !== expected.sessionId ||
    current.stateless !== expected.stateless
  )
    return false;
  reusableSessions.delete(digest);
  reusableSessions.set(digest, next);
  return true;
};

export const deleteIsolateSession = (digest: string, expected?: CachedMcpSession): boolean => {
  if (expected !== undefined) {
    const current = reusableSessions.get(digest);
    if (
      current !== undefined &&
      (current.sessionId !== expected.sessionId || current.stateless !== expected.stateless)
    )
      return false;
  }
  reusableSessions.delete(digest);
  return true;
};

const sealedHandlePattern = /exsec2?_[0-9a-f]+_/g;

/**
 * The key a session with this endpoint is kept under for the current caller session: the caller
 * session, the account and its credential generation, the URL and the headers. Nothing, so no
 * session is kept, when the invocation has no caller session.
 */
export const keptSessionDigest = (
  url: URL,
  headers: Readonly<Record<string, string>>,
  accountId?: string,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const caller = yield* CallerSession;
    if (caller === undefined) return undefined;
    const generations = yield* AccountGenerations;
    const generation = accountId === undefined ? undefined : generations.get(accountId);
    const normalizeSealed = accountId !== undefined && generation !== undefined;
    // oxlint-disable-next-line executor/authored-code-through-adapter -- crypto.subtle.digest
    return yield* Effect.promise(async () => {
      const canonicalHeaders = Object.entries(headers)
        .map(
          ([name, value]) =>
            [
              name.toLowerCase(),
              normalizeSealed ? value.replace(sealedHandlePattern, "exsec_sealed_") : value,
            ] as const,
        )
        .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
        .map(([name, value]) => `${name}:${value}`)
        .join("\n");
      const bytes = new TextEncoder().encode(
        `${caller}\0${accountId ?? ""}\0${generation ?? ""}\0${url.href}\0${canonicalHeaders}`,
      );
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    });
  });

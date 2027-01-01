import { ElicitationMode } from "@executor-js/mcp";
import type * as Cloudflare from "alchemy/Cloudflare";
import { Clock, Duration, Effect, Schema } from "effect";
import { McpSchema, type McpServer } from "effect/ai";

const prefix = "mcp-session:";
const retention = Duration.toMillis(Duration.days(7));
export const sessionsKept = { opened: 2_048, usedAgain: 2_048, prunedAfter: 64 } as const;
const usedAgainAfter = Duration.seconds(15);
const refreshedAfter = Duration.minutes(5);
const maximumLength = 16_384;

const SessionRecord = Schema.Struct({
  at: Schema.Number,
  session: Schema.Unknown,
  usedAgain: Schema.optionalKey(Schema.Boolean),
});
const decodeRecord = Schema.decodeUnknownOption(SessionRecord);
const decodeLogLevel = Schema.decodeUnknownOption(
  Schema.Struct({ logLevel: McpSchema.LoggingLevel }),
);

interface Aged {
  readonly name: string;
  readonly at: number;
}

type Loaded =
  | { readonly _tag: "missing" | "expired" | "invalid" }
  | { readonly _tag: "restored"; readonly session: unknown };

const keyOf = (mode: ElicitationMode, sessionId: string) => `${prefix}${mode}:${sessionId}`;
const sessionIdOf = (key: string) => key.slice(key.lastIndexOf(":") + 1);

export const mcpSessionStore = (storage: Cloudflare.DurableObjectStorage) => {
  const kv = storage.kv;
  const requests = new Map<string, number>();
  let opened: number = sessionsKept.prunedAfter;
  const touch = (name: string, now: number, firstAfter = usedAgainAfter) => {
    const record = decodeRecord(kv.get(name));
    if (record._tag === "None") return "missing";
    const { at, session, usedAgain } = record.value;
    const due = Duration.toMillis(usedAgain === true ? refreshedAfter : firstAfter);
    if (now - at < due || now - at > retention) return "kept";
    kv.put(name, { at: now, session, usedAgain: true });
    return "renewed";
  };
  const prune = (now: number) => {
    opened += 1;
    if (opened < sessionsKept.prunedAfter) return;
    opened = 0;
    const idle = { opened: Array<Aged>(), usedAgain: Array<Aged>() };
    const running = Array<string>();
    for (const [name, value] of kv.list({ prefix })) {
      if (requests.has(sessionIdOf(name))) {
        running.push(name);
        continue;
      }
      const record = decodeRecord(value);
      const at = record._tag === "Some" ? record.value.at : 0;
      const usedAgain = record._tag === "Some" && record.value.usedAgain === true;
      idle[usedAgain ? "usedAgain" : "opened"].push({ name, at });
    }
    for (const name of running) touch(name, now, Duration.zero);
    for (const kind of ["opened", "usedAgain"] as const)
      for (const [index, { name, at }] of idle[kind].sort((a, b) => b.at - a.at).entries())
        if (index >= sessionsKept[kind] || now - at > retention) kv.delete(name);
  };
  const refresh = (sessionId: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const renewed = yield* Effect.sync(() =>
        ElicitationMode.literals
          .map((mode) => touch(keyOf(mode, sessionId), now))
          .includes("renewed"),
      );
      if (renewed) yield* Effect.annotateCurrentSpan("executor.mcp.session.refresh", "renewed");
    }).pipe(
      Effect.catchCause(() => Effect.annotateCurrentSpan("executor.mcp.session.refresh", "failed")),
    );
  const inUse = (sessionId: string) =>
    Effect.acquireRelease(
      Effect.andThen(
        Effect.sync(() => {
          requests.set(sessionId, (requests.get(sessionId) ?? 0) + 1);
        }),
        refresh(sessionId),
      ),
      () =>
        Effect.andThen(
          refresh(sessionId),
          Effect.sync(() => {
            const left = (requests.get(sessionId) ?? 1) - 1;
            if (left === 0) requests.delete(sessionId);
            else requests.set(sessionId, left);
          }),
        ),
    );
  const sessions = (mode: ElicitationMode): McpServer.SessionStore => {
    const key = (sessionId: string) => keyOf(mode, sessionId);
    const save = (sessionId: string, session: McpServer.StoredSession) =>
      Effect.gen(function* () {
        if (JSON.stringify(session).length > maximumLength) {
          yield* Effect.annotateCurrentSpan("executor.mcp.session.store", "too_large");
          return;
        }
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sync(() => {
          const earlier = decodeRecord(kv.get(key(sessionId)));
          const usedAgain = earlier._tag === "Some" && earlier.value.usedAgain === true;
          kv.put(key(sessionId), { at: now, session, ...(usedAgain ? { usedAgain } : {}) });
          prune(now);
        });
      });
    const load = (sessionId: string, restore: (stored: unknown) => boolean) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const loaded = yield* Effect.sync((): Loaded => {
          const stored = kv.get(key(sessionId));
          if (stored === undefined) return { _tag: "missing" };
          const record = decodeRecord(stored);
          if (record._tag === "Some" && now - record.value.at > retention) {
            kv.delete(key(sessionId));
            return { _tag: "expired" };
          }
          if (record._tag === "None" || !restore(record.value.session)) {
            kv.delete(key(sessionId));
            return { _tag: "invalid" };
          }
          kv.put(key(sessionId), { at: now, session: record.value.session, usedAgain: true });
          return { _tag: "restored", session: record.value.session };
        });
        yield* Effect.annotateCurrentSpan("executor.mcp.session.restore", loaded._tag);
        if (loaded._tag !== "restored") return;
        const level = decodeLogLevel(loaded.session);
        yield* Effect.annotateCurrentSpan(
          "executor.mcp.session.log_level",
          level._tag === "Some" ? level.value.logLevel : "default",
        );
      }).pipe(
        Effect.catchCause(() =>
          Effect.annotateCurrentSpan("executor.mcp.session.restore", "failed"),
        ),
        Effect.withSpan("mcp.session.restore"),
      );
    return {
      save: (sessionId, session) =>
        save(sessionId, session).pipe(
          Effect.catchCause(() =>
            Effect.annotateCurrentSpan("executor.mcp.session.store", "failed"),
          ),
        ),
      load,
    };
  };
  return { sessions, inUse };
};

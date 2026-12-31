import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-sessions.verifies.ts";

const sessionsKept = 256;
const protocolVersion = "2025-06-18";

const sessions = Effect.gen(function* () {
  const host = yield* localHost;
  const http = yield* host.http();
  const post = (body: unknown, session?: string) =>
    http
      .execute(
        HttpClientRequest.post("/mcp").pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": protocolVersion,
            ...(session === undefined ? {} : { "mcp-session-id": session }),
          }),
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          response.text.pipe(
            Effect.map(() => ({
              status: response.status,
              session: response.headers["mcp-session-id"],
            })),
          ),
        ),
        Effect.scoped,
      );
  const open = Effect.gen(function* () {
    const opened = yield* post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "session-probe", version: "0" },
      },
    });
    expect(opened.status).toBe(200);
    expect(opened.session).toBeTypeOf("string");
    return opened.session ?? "";
  });
  const openMany = (count: number) => Effect.replicateEffect(open, count);
  const ping = (session: string) =>
    Effect.map(post({ jsonrpc: "2.0", id: 2, method: "ping" }, session), ({ status }) => status);
  return { open, openMany, ping };
});

tests(declarations, {
  "forgets-least-recently-used": () =>
    Effect.gen(function* () {
      const { open, openMany, ping } = yield* sessions;
      const first = yield* open;
      expect(yield* ping(first)).toBe(200);
      const later = yield* openMany(sessionsKept);
      expect(yield* ping(first), "the least recently used session is forgotten").toBe(404);
      expect(yield* ping(later[0] ?? ""), "the oldest of the newer sessions is kept").toBe(200);
      expect(yield* ping(later.at(-1) ?? "")).toBe(200);
      const again = yield* open;
      expect(yield* ping(again), "the forgotten client's new session works").toBe(200);
    }),
  "keeps-recently-used": () =>
    Effect.gen(function* () {
      const { open, openMany, ping } = yield* sessions;
      const first = yield* open;
      const second = yield* open;
      yield* openMany(sessionsKept - 2);
      expect(yield* ping(first), "every session up to the bound is kept").toBe(200);
      yield* open;
      expect(yield* ping(first), "a session used since is kept").toBe(200);
      expect(yield* ping(second), "the least recently used session is forgotten").toBe(404);
    }),
});

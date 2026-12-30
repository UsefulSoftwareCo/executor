import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Stream } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./request-limits.verifies.ts";

const mebibyte = 1024 * 1024;
const filler = new TextEncoder().encode("a".repeat(64 * 1024));

const justPast = (limit: number) =>
  HttpClientRequest.bodyStream(
    Stream.fromIterable(Array.from({ length: limit / filler.length + 1 }, () => filler)),
    { contentType: "application/json" },
  );

const sent = (http: HttpClient.HttpClient, path: string, limit: number) =>
  http
    .execute(
      HttpClientRequest.post(path).pipe(
        HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
        justPast(limit),
      ),
    )
    .pipe(
      Effect.flatMap((answer) =>
        Effect.map(answer.text, (text) => ({ status: answer.status, text })),
      ),
    );

tests(declarations, {
  "requests-over-a-limit-are-refused": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const http = yield* host.http();
      expect([
        yield* sent(http, "/mcp", 64 * mebibyte),
        yield* sent(http, "/api/auth/oauth2/token", mebibyte),
        yield* sent(http, "/v1/feedback", 64 * mebibyte),
      ]).toEqual([
        { status: 413, text: expect.stringMatching(/"code":-32600,.*larger than 64 MiB/u) },
        { status: 413, text: expect.stringContaining("larger than 1 MiB") },
        { status: 413, text: expect.stringContaining("larger than 64 MiB") },
      ]);
      const mcp = yield* host.mcp;
      const answer = yield* mcp.callTool("call", {
        calls: {
          path: "tools.executor.skills.list",
          input: { text: "a".repeat(20 * mebibyte) },
        },
      });
      expect(host.normaliser.value(answer)).toMatchObject({
        structuredContent: { status: "completed" },
      });
    }),
});

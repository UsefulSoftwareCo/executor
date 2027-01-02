import { expect } from "@effect/vitest";
import { localHost, sendPastLimit, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./request-limits.verifies.ts";

const mebibyte = 1024 * 1024;

const sent = (http: HttpClient.HttpClient, path: string, limit: number) =>
  sendPastLimit(
    http,
    HttpClientRequest.post(path).pipe(
      HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
    ),
    { limit },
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
        {
          status: 413,
          text: expect.stringMatching(/"code":-32600,.*larger than 64 MiB/u),
          beforeTheEnd: true,
        },
        { status: 413, text: expect.stringContaining("larger than 1 MiB"), beforeTheEnd: true },
        { status: 413, text: expect.stringContaining("larger than 64 MiB"), beforeTheEnd: true },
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

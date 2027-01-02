import { expect } from "@effect/vitest";
import { hostedProduct, hostedTestHost, sendPastLimit, tests } from "@executor-js/lab";
import { Effect, Redacted } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./request-limits.verifies.ts";

const mebibyte = 1024 * 1024;

const sent = (
  http: HttpClient.HttpClient,
  path: string,
  limit: number,
  headers: Record<string, string> = {},
) =>
  sendPastLimit(
    http,
    HttpClientRequest.post(path).pipe(
      HttpClientRequest.setHeaders({ accept: "application/json, text/event-stream", ...headers }),
    ),
    { limit },
  );

tests(declarations, {
  "requests-over-a-limit-are-refused": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "self-host") return;
      const host = yield* hostedTestHost;
      const anyone = yield* host.http({ credential: "none" });
      const administrator = yield* host.http();
      const groups = `/api/organizations/${encodeURIComponent(host.organization.id)}/groups`;
      expect([
        yield* sent(anyone, "/mcp", 64 * mebibyte, {
          authorization: `Bearer ${Redacted.value(host.administratorCredential)}`,
        }),
        yield* sent(anyone, "/api/auth/request-password-reset", mebibyte),
        yield* sent(administrator, groups, 64 * mebibyte),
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

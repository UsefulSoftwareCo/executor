import { expect } from "@effect/vitest";
import { hostedProduct, hostedTestHost, tests } from "@executor-js/lab";
import { Effect, Redacted, Stream } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./request-limits.verifies.ts";

const mebibyte = 1024 * 1024;
const filler = new TextEncoder().encode("a".repeat(64 * 1024));

const justPast = (limit: number) =>
  HttpClientRequest.bodyStream(
    Stream.fromIterable(Array.from({ length: limit / filler.length + 1 }, () => filler)),
    { contentType: "application/json" },
  );

const sent = (
  http: HttpClient.HttpClient,
  path: string,
  limit: number,
  headers: Record<string, string> = {},
) =>
  http
    .execute(
      HttpClientRequest.post(path).pipe(
        HttpClientRequest.setHeaders({ accept: "application/json, text/event-stream", ...headers }),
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

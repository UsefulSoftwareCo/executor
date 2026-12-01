import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import { largeOpenapiDocument } from "../../../../e2e/support/large-openapi.ts";
import {
  memberListText,
  storedToolOf,
  type ListedTool,
} from "../../../apps-host/src/node/member-list.ts";

const origin = "https://api.big.example.test";
const documentUrl = "https://docs.big.example.test/openapi.json";
const bytesPerList = 8 * 1024 * 1024;
const prose = "Returns the service’s “state” — café → ✅ or 🔴.";

const app = OpenApi.tools({
  prefix: "big",
  description: "A large API.",
  source: { url: documentUrl },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "big-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const listRequest = (executor = false) =>
  new Request("http://app.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
      ...(executor
        ? { "x-executor-call": JSON.stringify({ kind: "internal", via: "listing" }) }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

it.effect(
  "a 13.6 MB document is stored in pieces under 2 MB, a member's stored list of its summaries fits the 8 MiB cap its full tools pass, and a fresh copy calls without it",
  () =>
    Effect.gen(function* () {
      const text = JSON.stringify(largeOpenapiDocument(origin, 1000, prose));
      expect(text.length).toBeGreaterThan(13_000_000);
      const seen = { documents: 0, calls: [] as Array<string> };
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.url === documentUrl) {
            seen.documents++;
            return HttpClientResponse.fromWeb(
              request,
              new Response(text, { headers: { "content-type": "application/json" } }),
            );
          }
          seen.calls.push(`${request.method} ${new URL(request.url).pathname}`);
          return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
        }),
      );
      const database = join(mkdtempSync(join(tmpdir(), "openapi-big-")), "app.sqlite");
      const first = yield* Testing.make(app, { http, database, print: "none" });
      const listedAt = performance.now();
      const response = yield* first.fetch(listRequest(), { as: "ada" });
      const answer = (yield* Effect.promise(() => response.json())) as {
        readonly result: { readonly tools: ReadonlyArray<ListedTool> };
      };
      const firstListMs = Math.round(performance.now() - listedAt);
      expect(answer.result.tools).toHaveLength(1001);
      const rows = yield* first.sql<{
        readonly id: string;
        readonly bytes: number;
      }>`SELECT id, length(value) AS bytes FROM apps_key_value WHERE id LIKE 'apps/openapi/big/%'`.pipe(
        Effect.orDie,
      );
      const largest = Math.max(...rows.map((row) => row.bytes));
      expect(largest).toBeLessThan(2_000_000);
      const summaryResponse = yield* first.fetch(listRequest(true), { as: "ada" });
      const summaries = (yield* Effect.promise(() => summaryResponse.json())) as {
        readonly result: { readonly tools: ReadonlyArray<ListedTool> };
      };
      expect(summaries.result.tools).toHaveLength(1001);
      const summaryBytes = JSON.stringify(summaries.result.tools).length;
      expect(summaryBytes).toBeLessThan(JSON.stringify(answer.result.tools).length / 2);
      const memberListBytes = (tools: ReadonlyArray<ListedTool>) => {
        const stored = tools.map(storedToolOf);
        return {
          bytes: new TextEncoder().encode(
            memberListText({
              tools: stored,
              instructions: null,
              listedTotal: null,
              unavailable: null,
            }),
          ).length,
          marked: stored.filter((tool) => tool.perTool === true).length,
          readOnly: stored.filter((tool) => tool.readOnly).length,
        };
      };
      const fullList = memberListBytes(answer.result.tools);
      const summaryList = memberListBytes(summaries.result.tools);
      expect(fullList.bytes).toBeGreaterThan(bytesPerList);
      expect(summaryList.bytes).toBeLessThan(bytesPerList / 16);
      expect(summaryList.marked).toBe(1001);
      expect(fullList.marked).toBe(0);
      expect(summaryList.readOnly).toBe(fullList.readOnly);
      expect(summaryList.readOnly).toBeGreaterThan(0);
      const name = answer.result.tools.find((tool) => tool.name.startsWith("big.get"))?.name ?? "";
      const second = yield* Testing.make(app, { http, database, print: "none" });
      const calledAt = performance.now();
      const called = yield* second.callTool(name, { path: { id: "7" } }, { as: "ada" });
      const coldCallMs = Math.round(performance.now() - calledAt);
      expect(called.isError).toBe(false);
      expect(seen.documents).toBe(1);
      expect(seen.calls).toHaveLength(1);
      mkdirSync(".local/openapi", { recursive: true });
      writeFileSync(
        ".local/openapi/large-document.json",
        JSON.stringify({
          documentBytes: text.length,
          firstListMs,
          coldCallMs,
          pieces: rows.length,
          storedBytes: rows.reduce((total, row) => total + row.bytes, 0),
          largestPieceBytes: largest,
          listedBytes: JSON.stringify(answer.result.tools).length,
          summaryListedBytes: summaryBytes,
          memberListBytesFull: fullList.bytes,
          memberListBytesSummaries: summaryList.bytes,
          memberListBytesCap: bytesPerList,
        }),
      );
    }),
  120_000,
);

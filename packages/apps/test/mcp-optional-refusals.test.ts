import { expect } from "@effect/vitest";
import { property, requireSession, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { collectTelemetry } from "@executor-js/telemetry";
import { mcpClientEffect } from "../src/implementation/mcp.ts";
import declarations from "./mcp-optional-refusals.verifies.ts";

interface ExportedSpan {
  readonly name: string;
  readonly attributes: ReadonlyArray<{
    readonly key: string;
    readonly value: { readonly stringValue?: string; readonly intValue?: number | string };
  }>;
  readonly status?: { readonly code: number };
}

const exported = (traces: ReadonlyArray<string>): ReadonlyArray<ExportedSpan> =>
  traces.flatMap((body) =>
    (
      JSON.parse(body) as {
        readonly resourceSpans: ReadonlyArray<{
          readonly scopeSpans: ReadonlyArray<{ readonly spans: ReadonlyArray<ExportedSpan> }>;
        }>;
      }
    ).resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)),
  );

const attribute = (span: ExportedSpan, key: string) =>
  span.attributes.find((entry) => entry.key === key)?.value;

const url = "https://mcp.example/mcp";

const server =
  (session: boolean, pages: number) =>
  async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const message = (await request.json()) as {
      readonly id?: number | string;
      readonly method: string;
      readonly params?: { readonly cursor?: string };
    };
    if (message.id === undefined) return new Response(null, { status: 202 });
    const page = Number(message.params?.cursor ?? "0");
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "refusing", version: "1.0.0" },
          }
        : {
            tools: [{ name: `tool-${page}`, inputSchema: { type: "object" } }],
            ...(page + 1 < pages ? { nextCursor: String(page + 1) } : {}),
          };
    return Response.json(
      { jsonrpc: "2.0", id: message.id, result },
      session ? { headers: { "mcp-session-id": "session-1" } } : {},
    );
  };

tests(declarations, {
  "optional-405-not-failed": property(
    {
      session: Schema.Boolean,
      pages: Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
    },
    ({ session, pages }) =>
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => requireSession().egress.standIn(url, server(session, pages))),
          (remove) => Effect.sync(remove),
        );
        const { value, telemetry } = yield* collectTelemetry(
          mcpClientEffect({ url }).pipe(
            Effect.flatMap((client) => client.list),
            Effect.withSpan("app.dispatch"),
          ),
        );
        expect(value.tools.map((tool) => tool.name)).toEqual(
          Array.from({ length: pages }, (_, page) => `tool-${page}`),
        );
        const spans = exported(telemetry.traces);
        for (const span of spans) {
          expect(span.name).toMatch(/^(app\.dispatch|provider\.mcp\.[a-z]+)$/u);
          expect(span.status?.code).not.toBe(2);
          expect(attribute(span, "error.type")).toBeUndefined();
        }
        const refused = spans
          .filter((span) => Number(attribute(span, "http.response.status_code")?.intValue) === 405)
          .map((span) => `${span.name} ${attribute(span, "http.request.method")?.stringValue}`)
          .toSorted();
        expect(refused).toEqual(
          session
            ? ["provider.mcp.http DELETE", "provider.mcp.http GET"]
            : ["provider.mcp.http GET"],
        );
      }),
  ),
});

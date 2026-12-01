import { Effect, Schedule } from "effect";
import { Evidence, Telemetry } from "./evidence.ts";
import type { McpClient } from "./mcp-client.ts";

export const writes =
  /^\s*(insert|update|delete|replace|with\b[\s\S]*\b(insert|update|delete)\b)/iu;

// external: the trace collector stands in for a span it has not received yet, one still running such as the background tool listing's apps-host.freshen, with a placeholder named this way.
const stillToCome = (operationName: string) => operationName.startsWith("[missing parent");

export type Connection = Effect.Success<ReturnType<McpClient["Service"]["connect"]>>;

export const send = (client: Connection, operation: string, name: string, args: unknown) =>
  client.use(operation, (client, signal) =>
    client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { signal }),
  );

export const measuredTool = (
  client: Connection,
  operation: string,
  name: string,
  args: unknown,
  from: "mcp.tool.call" | "tools/call" | "request" = "mcp.tool.call",
) =>
  Effect.gen(function* () {
    const evidence = yield* Evidence,
      telemetry = yield* Telemetry;
    const called = yield* send(client, operation, name, args);
    const request = (yield* evidence.requests).filter((request) => request.path === "/mcp").at(-1);
    if (request === undefined) return yield* Effect.die(new Error("MCP request evidence missing"));
    return yield* telemetry.query(request.traceId).pipe(
      Effect.flatMap((result) => {
        const present = new Set(result.data.map(({ span }) => span.spanId));
        const root =
          from === "request"
            ? result.data.find(
                ({ span }) => span.parentSpanId === null || !present.has(span.parentSpanId),
              )
            : result.data.find((entry) => entry.span.operationName === from);
        const complete = result.data.some(
          (entry) => String(entry.span.tags["http.response.status_code"]) === "200",
        );
        if (root === undefined || !complete)
          return Effect.fail(new Error("The completed server trace must reach the collector"));
        const byId = new Map(result.data.map(({ span }) => [span.spanId, span]));
        const unended = new Set<string>();
        const path = (spanId: string | null) => {
          const names: string[] = [];
          const visited = new Set<string>();
          let parent = spanId;
          while (parent !== null && !visited.has(parent)) {
            if (parent === root.span.spanId) return names;
            if (from === "request" && byId.get(parent) === undefined) {
              if (spanId !== null) unended.add(spanId);
              return names;
            }
            visited.add(parent);
            const span = byId.get(parent);
            names.push(span?.operationName ?? "");
            parent = span?.parentSpanId ?? null;
          }
          return from === "request" ? names : undefined;
        };
        const all: Array<{
          readonly under: string;
          readonly text: string;
          readonly background: boolean;
          readonly path: string;
        }> = [];
        const served = result.data.find(
          ({ span }) => String(span.tags["http.response.status_code"]) === "200",
        );
        const above = new Set(
          [served?.span, root.span]
            .filter((span) => span !== undefined && !stillToCome(span.operationName))
            .map((span) => span!.spanId),
        );
        const awaitsParent = (spanId: string | null) => {
          const visited = new Set<string>();
          for (let parent = spanId; parent !== null && !visited.has(parent);) {
            if (above.has(parent)) return false;
            visited.add(parent);
            const span = byId.get(parent);
            if (span === undefined) return false;
            if (stillToCome(span.operationName)) return true;
            parent = span.parentSpanId;
          }
          return false;
        };
        let incomplete = false;
        for (const { span } of result.data) {
          if (span.operationName !== "sql.execute") continue;
          if (awaitsParent(span.parentSpanId)) incomplete = true;
          const names = path(span.parentSpanId);
          if (names === undefined || names.some((name) => name.startsWith("runtime."))) continue;
          all.push({
            path: names.join(" < "),
            background:
              names.includes("apps-host.freshen") ||
              (span.parentSpanId !== null && unended.has(span.parentSpanId)),
            under: names[0] ?? "mcp.tool.call",
            text: String(span.tags["db.query.text"] ?? "")
              .replace(/\s+/g, " ")
              .trim(),
          });
        }
        if (
          all.length === 0 &&
          !result.data.some(({ span }) => span.operationName === "sql.execute")
        )
          return Effect.fail(new Error("The request's SQL must reach the collector"));
        if (incomplete)
          return Effect.fail(
            new Error(
              "Every span above the request's statements must reach the collector, so a statement of the background tool listing is told apart from the call's by its apps-host.freshen span",
            ),
          );
        const counts = new Map<string, number>();
        for (const { text } of all) counts.set(text, (counts.get(text) ?? 0) + 1);
        return Effect.succeed({
          result: called.structuredContent,
          traceId: request.traceId,
          count: all.length,
          texts: all.map(({ text }) => text),
          statements: all.map(({ under, text, background, path }) => ({
            under,
            background,
            path,
            text: text.slice(0, 160),
          })),
          readTwice: [...counts]
            .filter(([text, n]) => n > 1 && !writes.test(text))
            .map(([text, n]) => ({ times: n, text: text.slice(0, 160) })),
          writes: all
            .filter(({ text }) => writes.test(text))
            .map(({ under, text }) => ({ under, text: text.slice(0, 160) })),
        });
      }),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 90 }),
      Effect.timeout("100 seconds"),
    );
  });

export const measured = (
  client: Connection,
  operation: string,
  path: string,
  from: "mcp.tool.call" | "tools/call" | "request" = "mcp.tool.call",
) => measuredTool(client, operation, "call", { calls: { path, input: {} } }, from);

import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { body, type Session } from "./api.ts";
import type { McpClient } from "./mcp-client.ts";
import type { MemberMcpUpstream, UpstreamMember } from "./member-mcp-upstream.ts";

type Connected = Effect.Success<ReturnType<McpClient["Service"]["connect"]>>;

const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

export const tool = (client: Connected, label: string, name: string, args: unknown) =>
  Effect.gen(function* () {
    let result = yield* client.use(label, (client, signal) =>
      client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
        signal,
        timeout: 300_000,
      }),
    );
    for (let round = 1; round <= 5; round++) {
      const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
      if (pending._tag === "None") return result.structuredContent ?? null;
      const requestId = pending.value.requestId;
      result = yield* client.use(`${label}: approve`, (client, signal) =>
        client.callTool(
          { name: "resume", arguments: { requestId, response: { action: "accept", content: {} } } },
          undefined,
          { signal },
        ),
      );
    }
    return result.structuredContent ?? null;
  });

export const linkLocalMemberKey = (
  session: Session,
  headers: Record<string, string>,
  app: string,
  token: string,
  label: string,
) =>
  Effect.gen(function* () {
    const connection = yield* body(
      Schema.Struct({ id: Schema.String }),
      yield* session.send(
        "POST",
        "/v1/account-connections",
        { owner: "local", target: { app, requirement: "work", scope: "user" } },
        headers,
      ),
    );
    const submitted = yield* session.send(
      "POST",
      "/v1/account-connections/submit",
      {
        connection: connection.id,
        owner: "local",
        method: "key",
        label,
        fields: { api_key: token },
      },
      headers,
    );
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  });

const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
  remaining: Schema.Number,
});

export const searchAll = (client: Connected, label: string, namespace: string, query: string) =>
  Effect.flatMap(tool(client, label, "search", { namespace, query, limit: 50 }), (answer) =>
    Schema.decodeUnknownEffect(Page)(answer),
  );

const Called = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Boolean,
      value: Schema.optional(Schema.Unknown),
      error: Schema.optional(Schema.Unknown),
    }),
    toolCalls: Schema.Array(Schema.Struct({ outcome: Schema.String })),
  }),
});

export const callPath = (client: Connected, label: string, path: string, input: unknown) =>
  Effect.flatMap(tool(client, label, "call", { calls: { path, input } }), (answer) =>
    Effect.map(Schema.decodeUnknownEffect(Called)(answer), (called) => ({
      answer,
      execution: called.execution,
    })),
  );

export const callsReceived = (upstream: MemberMcpUpstream, name: string) =>
  Effect.map(upstream.received, (all) =>
    all
      .filter((entry) => entry.method === "tools/call" && entry.tool === name)
      .map((entry) => ({ member: entry.member, status: entry.status })),
  );

export const nearTheEnd = (upstream: MemberMcpUpstream, member: UpstreamMember, fromEnd: number) =>
  Effect.map(upstream.toolNames(member), (names) => ({
    count: names.length,
    name: names[names.length - fromEnd] ?? "",
  }));

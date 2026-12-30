import { expect } from "@effect/vitest";
import { property, requireSession, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import type { ElicitationResponse } from "../src/contracts/elicitation.ts";
import { mcpClientEffect } from "../src/implementation/mcp.ts";
import declarations from "./mcp-form-call.verifies.ts";

const url = "https://mcp.example/mcp";
const name = "send_message";
const input = { to: "someone@example.com" };

interface Message {
  readonly id?: number | string;
  readonly method: string;
  readonly params?: {
    readonly name?: string;
    readonly arguments?: unknown;
    readonly requestState?: string;
    readonly inputResponses?: Readonly<Record<string, ElicitationResponse>>;
    readonly _meta?: Readonly<Record<string, unknown>>;
  };
}

const approval = (round: number) => ({
  mode: "form",
  message: `Send this message? (${round})`,
  requestedSchema: {
    type: "object",
    required: ["approval_choice"],
    properties: {
      approval_choice: {
        type: "string",
        title: "Allow this action?",
        enum: ["ALLOW_ONCE", "DENY_ONCE"],
        enumNames: ["Allow once", "Don't allow"],
      },
    },
  },
});

// external: answers as Google's Workspace servers do: no sessions, and approval asked in a call's result.
const server =
  (calls: Array<Message>, rounds: number, stream: boolean) =>
  async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const message = (await request.json()) as Message;
    if (message.id === undefined) return new Response(null, { status: 202 });
    const { id, params } = message;
    const answer = (result: object) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id, result });
      return stream
        ? new Response(`: open\n\nevent: message\ndata: ${body}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          })
        : new Response(body, { headers: { "content-type": "application/json" } });
    };
    if (message.method === "initialize")
      return answer({
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "approving", version: "1.0.0" },
      });
    calls.push(message);
    const capabilities = params?._meta?.["io.modelcontextprotocol/clientCapabilities"];
    if (
      request.headers.get("mcp-protocol-version") !== "2026-07-28" ||
      JSON.stringify(capabilities) !== '{"elicitation":{"form":{}}}'
    )
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32021,
            message: "This action requires user confirmation",
            data: { requiredCapabilities: { elicitation: { form: {} } } },
          },
        },
        { status: 400 },
      );
    const asked = params?.requestState === undefined ? 0 : Number(params.requestState);
    const given = params?.inputResponses?.approval_choice;
    if (asked > 0 && given?.action !== "accept")
      return answer({
        resultType: "complete",
        isError: true,
        content: [{ type: "text", text: "denied" }],
      });
    return answer(
      asked < rounds
        ? {
            resultType: "input_required",
            requestState: String(asked + 1),
            inputRequests: {
              approval_choice: { method: "elicitation/create", params: approval(asked + 1) },
            },
          }
        : { resultType: "complete", content: [{ type: "text", text: "sent" }] },
    );
  };

const standIn = (calls: Array<Message>, rounds: number, stream: boolean) =>
  Effect.acquireRelease(
    Effect.sync(() => requireSession().egress.standIn(url, server(calls, rounds, stream))),
    (remove) => Effect.sync(remove),
  );

const accepted: ElicitationResponse = {
  action: "accept",
  content: { approval_choice: "ALLOW_ONCE" },
};

tests(declarations, {
  "asks-and-sends-the-answer": property(
    {
      stream: Schema.Boolean,
      rounds: Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
      last: Schema.Literals(["accept", "decline", "cancel"]),
    },
    ({ stream, rounds, last }) =>
      Effect.gen(function* () {
        const calls: Array<Message> = [];
        const shown: Array<string> = [];
        yield* standIn(calls, rounds, stream);
        const client = yield* mcpClientEffect({ url });
        const result = yield* client.call(name, input, {
          elicit: async (request) => {
            shown.push(request.message);
            return shown.length < rounds || last === "accept" ? accepted : { action: last };
          },
        });
        expect(result).toEqual(
          last === "accept"
            ? { content: [{ type: "text", text: "sent" }] }
            : { isError: true, content: [{ type: "text", text: "denied" }] },
        );
        expect(shown).toEqual(
          Array.from({ length: rounds }, (_, round) => `Send this message? (${round + 1})`),
        );
        const [, first, ...answers] = calls;
        expect(calls.map(({ params }) => [params?.name, params?.arguments])).toEqual(
          Array.from({ length: rounds + 2 }, () => [name, input]),
        );
        expect(first?.params).not.toHaveProperty("requestState");
        expect(answers.map(({ params }) => params?.requestState)).toEqual(
          Array.from({ length: rounds }, (_, round) => String(round + 1)),
        );
        expect(answers.at(-1)?.params?.inputResponses).toEqual({
          approval_choice: last === "accept" ? accepted : { action: last },
        });
      }),
  ),
  "no-forms-no-second-call": property({ stream: Schema.Boolean }, ({ stream }) =>
    Effect.gen(function* () {
      const calls: Array<Message> = [];
      yield* standIn(calls, 1, stream);
      const client = yield* mcpClientEffect({ url });
      const error = yield* Effect.flip(client.call(name, input, {}));
      expect(error).toMatchObject({ upstream: { code: -32021 } });
      expect(calls).toHaveLength(1);
    }),
  ),
});

import { expect } from "@effect/vitest";
import { localHost, startEventCallback, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-native-events.verifies.ts";

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.optional(
      Schema.Struct({
        events: Schema.optional(Schema.Array(Schema.Unknown)),
        id: Schema.optional(Schema.String),
      }),
    ),
    error: Schema.optional(Schema.Struct({ code: Schema.Number })),
  }),
);

const native = "?elicitation_mode=native";

const stateless = (
  query: string,
  method: string,
  params: Record<string, unknown>,
  methodHeader = method,
) =>
  HttpClientRequest.post(`/mcp${query}`).pipe(
    HttpClientRequest.setHeaders({
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": methodHeader,
    }),
    HttpClientRequest.bodyJsonUnsafe({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  );

const client = Effect.gen(function* () {
  const http = yield* (yield* localHost).http();
  return (request: HttpClientRequest.HttpClientRequest) =>
    http.execute(request).pipe(
      Effect.flatMap((response) =>
        response.text.pipe(
          Effect.map((text) => ({
            status: response.status,
            ...Schema.decodeUnknownSync(Answer)(text),
          })),
        ),
      ),
      Effect.scoped,
    );
});

const subscription = (url: string) => ({
  name: "executor.app_event",
  delivery: { mode: "webhook", url, secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}` },
});

tests(declarations, {
  "client-approvals-list-events": () =>
    Effect.gen(function* () {
      const send = yield* client;
      for (const query of [native, ""]) {
        const listed = yield* send(stateless(query, "events/list", {}));
        expect({ query, status: listed.status, error: listed.error }).toEqual({
          query,
          status: 200,
          error: undefined,
        });
        expect(Array.isArray(listed.result?.events)).toBe(true);
      }
      const tools = yield* send(stateless(native, "tools/list", {}));
      expect(tools.error?.code).toBe(-32022);
      const disguised = yield* send(
        stateless(native, "tools/call", { name: "search", arguments: {} }, "events/list"),
      );
      expect(disguised).toMatchObject({ status: 400, error: { code: -32020 } });
    }),
  "client-approvals-subscribe-events": () =>
    Effect.gen(function* () {
      const send = yield* client;
      const receiver = yield* startEventCallback;
      const params = subscription(receiver.url);
      const subscribed = yield* send(stateless(native, "events/subscribe", params));
      expect(subscribed).toMatchObject({
        status: 200,
        result: { id: expect.stringMatching(/^evs_/u) },
      });
      expect(yield* receiver.verifications).toBe(1);
      const refreshed = yield* send(stateless("", "events/subscribe", params));
      expect(refreshed.result?.id).toBe(subscribed.result?.id);
      expect(yield* receiver.verifications).toBe(1);
    }),
  "client-approvals-unsubscribe-events": () =>
    Effect.gen(function* () {
      const send = yield* client;
      const receiver = yield* startEventCallback;
      const params = subscription(receiver.url);
      const subscribe = send(stateless("", "events/subscribe", params));
      expect((yield* subscribe).status).toBe(200);
      const unsubscribed = yield* send(
        stateless(native, "events/unsubscribe", {
          name: params.name,
          delivery: { mode: "webhook", url: receiver.url },
        }),
      );
      expect({ status: unsubscribed.status, error: unsubscribed.error }).toEqual({
        status: 200,
        error: undefined,
      });
      expect((yield* subscribe).status).toBe(200);
      expect(yield* receiver.verifications).toBe(2);
    }),
});

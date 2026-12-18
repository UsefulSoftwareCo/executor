import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-native-events.verifies.ts";

const Answer = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.optional(Schema.Struct({ events: Schema.Array(Schema.Unknown) })),
    error: Schema.optional(Schema.Struct({ code: Schema.Number })),
  }),
);

const stateless = (query: string, method: string, params: Record<string, unknown>) =>
  HttpClientRequest.post(`/mcp${query}`).pipe(
    HttpClientRequest.setHeaders({
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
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

tests(declarations, {
  "client-approvals-list-events": () =>
    Effect.gen(function* () {
      const http = yield* (yield* localHost).http();
      const send = (request: HttpClientRequest.HttpClientRequest) =>
        http.execute(request).pipe(
          Effect.flatMap((response) =>
            response.text.pipe(
              Effect.map((text) => ({
                status: response.status,
                answer: Schema.decodeUnknownSync(Answer)(text),
                text,
              })),
            ),
          ),
          Effect.scoped,
        );
      for (const query of ["?elicitation_mode=native", ""]) {
        const listed = yield* send(stateless(query, "events/list", {}));
        expect({ query, status: listed.status, error: listed.answer.error }).toEqual({
          query,
          status: 200,
          error: undefined,
        });
        expect(Array.isArray(listed.answer.result?.events)).toBe(true);
      }
      const tools = yield* send(stateless("?elicitation_mode=native", "tools/list", {}));
      expect(tools.answer.error?.code).toBe(-32022);
    }),
});

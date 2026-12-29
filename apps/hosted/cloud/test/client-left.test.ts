import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cause, Effect, Exit, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { forwardMcpRequest, readMcpRequestBody } from "../src/implementation/mcp-forward.ts";
import { startGateway } from "../testing/client-left/workerd.ts";
import { productionFlags } from "../testing/production-workers.ts";
import declarations from "./client-left.verifies.ts";

const setup = Effect.acquireRelease(
  Effect.flatMap(productionFlags("Api"), (flags) => Effect.promise(() => startGateway(flags))),
  (gateway) => Effect.promise(() => gateway.stop()),
);

const failures = {
  "client left": () => new DOMException("The client has disconnected", "AbortError"),
  "connection lost": () => new Error("Network connection lost."),
  "session says so": () =>
    Object.assign(new DOMException("The client has disconnected", "AbortError"), { remote: true }),
  "session reset": () => new Error("Durable Object reset because it broke."),
} as const;

tests(declarations, {
  "a-half-sent-request-goes-no-further": property(
    {},
    (_, { setup: gateway }) =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(() => gateway.send("lookup", false))).toEqual({
          status: 200,
          answer: "200",
          received: 1,
        });
        expect(yield* Effect.promise(() => gateway.send("reset", false))).toEqual({
          status: 500,
          failure: expect.stringContaining("Durable Object reset"),
          answer: "500",
          received: 1,
        });
        expect(yield* Effect.promise(() => gateway.send("lookup", true))).toEqual({
          status: 499,
          clientLeft: "sending",
          received: 0,
        });
      }),
    { setup, runs: 1 },
  ),
  "only-the-client-leaving-is-499": property(
    {
      method: Schema.Literals(["POST", "GET", "DELETE"]),
      failure: Schema.Literals([
        "client left",
        "connection lost",
        "session says so",
        "session reset",
      ]),
      stays: Schema.Boolean,
    },
    ({ method, failure, stays }) =>
      Effect.gen(function* () {
        const client = new AbortController();
        const request = HttpServerRequest.fromWeb(
          new Request("https://example.test/mcp", {
            method,
            signal: client.signal,
            ...(method === "POST"
              ? { body: '{"jsonrpc":"2.0","id":1,"method":"tools/call"}' }
              : {}),
          }),
        );
        const error = failures[failure]();
        const body = yield* readMcpRequestBody.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        );
        let forwarded = 0;
        const answered = yield* forwardMcpRequest(request, body, () =>
          Effect.suspend(() => {
            forwarded += 1;
            if (!stays) client.abort(error);
            return Effect.die(error);
          }),
        ).pipe(Effect.withSpan("mcp.session.forward"), Effect.exit);
        expect(forwarded).toBe(1);
        if (failure === "client left" && !stays)
          return expect(Exit.isSuccess(answered) && answered.value.status).toBe(499);
        expect(Exit.isFailure(answered) && Cause.squash(answered.cause)).toBe(error);
      }),
    { runs: 40 },
  ),
});

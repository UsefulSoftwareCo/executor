import { withKeepAlive } from "@executor-js/mcp";
import { Effect, Fiber, Stream } from "effect";
import { HttpBody, HttpServerRequest, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import {
  gatewayKeepsAlive,
  keepAliveUnlessGatewayDoes,
} from "../src/implementation/mcp-keep-alive.ts";

const silent = HttpServerResponse.empty().pipe(
  HttpServerResponse.setBody(HttpBody.stream(Stream.never, "text/event-stream")),
  HttpServerResponse.setHeader("content-type", "text/event-stream"),
);
const writes = (response: HttpServerResponse.HttpServerResponse, seconds: number) =>
  Effect.gen(function* () {
    const { body } = response;
    if (!(body instanceof HttpBody.Stream)) return yield* Effect.die("the answer has no stream");
    let count = 0;
    const reader = yield* Effect.forkChild(
      Stream.runForEach(body.stream, () => Effect.sync(() => (count += 1))),
      { startImmediately: true },
    );
    for (let passed = 0; passed < seconds; passed += 1) yield* TestClock.adjust("1 second");
    yield* Fiber.interrupt(reader);
    return count;
  });

export const idleFor = (seconds: number, gateway: "old" | "new", session: "old" | "new") =>
  Effect.gen(function* () {
    const request = HttpServerRequest.fromWeb(
      new Request("https://mcp.test/mcp", {
        method: "POST",
        headers: gateway === "new" ? gatewayKeepsAlive : {},
      }),
    );
    const fromSession =
      session === "old"
        ? withKeepAlive(silent)
        : yield* keepAliveUnlessGatewayDoes(Effect.succeed(silent)).pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          );
    return {
      session: yield* writes(fromSession, seconds),
      client: yield* writes(gateway === "new" ? withKeepAlive(fromSession) : fromSession, seconds),
    };
  });

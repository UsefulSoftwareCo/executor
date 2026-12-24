import { Deferred, Effect, Fiber, Stream } from "effect";
import { HttpBody, HttpEffect, HttpServerRequest } from "effect/http";
import { TestClock } from "effect/testing";
import { notesSession } from "./notes-session.ts";

const protocol = "2026-07-28";
const subscribe = () =>
  new Request("http://mcp.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": protocol,
      "mcp-method": "subscriptions/listen",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "subscriptions/listen",
      params: {
        notifications: { toolsListChanged: true },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocol,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

export const idleSubscription = (keepsAlive: boolean | undefined, minutes: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const { http } = yield* notesSession(
      {
        callTool: () => Effect.die("nobody calls a tool"),
        resumeInvocation: () => Effect.die("nobody asks for approval"),
      },
      "model",
      keepsAlive === undefined ? {} : { keepsAlive },
    );
    const written: Array<string> = [];
    const opened = yield* Deferred.make<void>();
    const open = yield* Effect.forkChild(
      HttpEffect.toHandled(http, (_request, response) =>
        response.body instanceof HttpBody.Stream
          ? Stream.runForEach(response.body.stream, (piece) => {
              written.push(new TextDecoder().decode(piece));
              return Deferred.succeed(opened, undefined);
            })
          : Effect.die("the subscription did not stay open"),
      ).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(subscribe()),
        ),
      ),
      { startImmediately: true },
    );
    yield* Effect.raceFirst(Deferred.await(opened), Fiber.join(open));
    const pieces: Array<number> = [];
    for (const many of minutes) {
      const from = written.length;
      for (let passed = 0; passed < many * 60; passed += 5) yield* TestClock.adjust("5 seconds");
      pieces.push(written.length - from);
    }
    const stillOpen = open.pollUnsafe() === undefined;
    yield* Effect.forkDetach(Fiber.interrupt(open));
    return { first: written[0] ?? "", pieces, stillOpen };
  }).pipe(Effect.scoped);

import { Effect, Fiber, Schema } from "effect";
import { McpSchema } from "effect/ai";
import type { Json } from "effect/Schema";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { fileOf } from "../../sdk/testing/large-answers.ts";
import type { McpExecutionResult } from "../src/contracts/execute.ts";
import { executionResultContent } from "../src/contracts/media.ts";
import { writtenInPieces } from "../src/implementation/large-replies.ts";
import { nativeResult } from "../src/implementation/native-apps.ts";
import { memoryInUse } from "./held-input.ts";
import { notesSession } from "./notes-session.ts";

const completed = (value: Json) =>
  ({
    status: "completed",
    execution: { ok: true, value: { ok: true, value }, toolCalls: [] },
    unavailableApps: [],
  }) as unknown as McpExecutionResult;
const protocol = "2025-06-18";
const decodeResult = Schema.decodeUnknownSync(McpSchema.CallToolResult);
const encodeResult = Schema.encodeSync(McpSchema.CallToolResult);
const messageOf = (value: Json, native: boolean) =>
  encodeResult(
    native
      ? nativeResult(completed(value), protocol)
      : decodeResult(executionResultContent(completed(value), protocol)),
  );

export const heldByTheLibrary = (value: Json, native: boolean) =>
  Effect.gen(function* () {
    let characters = 0;
    const answered = Effect.sync(() => {
      const text = JSON.stringify(messageOf(value, native));
      characters = text.length;
      return HttpServerResponse.text(text, { contentType: "application/json" });
    });
    yield* writtenInPieces(answered, 1_000_000);
    return characters;
  }).pipe(Effect.scoped);

const cloudResults = {
  singleBytes: 32_000_000,
  memoryBytes: 128_000_000,
  copiesWhileAnswering: 3,
  inPiecesFrom: 1_000_000,
  turns: {
    runningBytes: 48_000_000,
    copiesWhileArriving: 3,
    answeringBytes: 24_000_000,
    waitMillis: 30_000,
    firstMillis: 10_000,
    guessMillis: 5_000,
    longestMillis: 60_000,
    restMillisPerMegabyte: 150,
  },
};
const longNames = (characters: number): Json => ({ [fileOf(characters)]: [1] });
const lines = (characters: number): Json => ({
  lines: (fileOf(characters).match(/.{1,700}/gu) ?? []).map((text, at) => ({ at, text })),
});
const besideImage = (characters: number): Json => ({
  text: fileOf(1_300_000),
  image: { type: "image", mimeType: "image/png", data: fileOf(characters) },
});
const image = (characters: number): Json => ({
  text: "ok",
  image: { type: "image", mimeType: "image/png", data: fileOf(characters) },
});
const shapes = { file: fileOf, name: longNames, lines, "beside an image": besideImage, image };

export const heldWhileSending = (
  shape: keyof typeof shapes,
  characters: number,
  stops: "never" | "leaves" | "stalls" | "stalls at the opening" | "reads slowly",
) =>
  Effect.gen(function* () {
    const session = yield* notesSession(
      {
        callTool: () =>
          Effect.sync(() => ({
            status: "completed" as const,
            value: shapes[shape](characters),
          })).pipe(Effect.delay(stops === "stalls at the opening" ? "20 seconds" : 0)),
        resumeInvocation: () => Effect.die("nothing here asks for approval"),
      },
      "model",
      { results: cloudResults },
    );
    const post = (id: number, method: string, params: unknown, known?: string) =>
      HttpServerRequest.fromWeb(
        new Request("http://mcp.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(known === undefined
              ? {}
              : { "mcp-session-id": known, "mcp-protocol-version": protocol }),
          },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        }),
      );
    const answering = <A>(
      request: HttpServerRequest.HttpServerRequest,
      read: (response: Response) => Effect.Effect<A>,
    ) =>
      Effect.gen(function* () {
        const seen: Array<A> = [];
        yield* HttpEffect.toHandled(Effect.interruptible(session.http), (_request, response) =>
          Effect.gen(function* () {
            const context = yield* Effect.context<never>();
            seen.push(yield* read(HttpServerResponse.toWeb(response, { context })));
          }),
        ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
        return seen[0]!;
      });
    const known = yield* answering(
      post(0, "initialize", {
        protocolVersion: protocol,
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      }),
      (response) => Effect.succeed(response.headers.get("mcp-session-id") ?? ""),
    );
    const call = post(
      1,
      "tools/call",
      { name: "call", arguments: { calls: { path: "tools.notes.read", input: {} } } },
      known,
    );
    const before = yield* memoryInUse;
    const held = Effect.map(memoryInUse, (now) => now - before);
    const pass = (minutes: number) =>
      Effect.gen(function* () {
        for (let passed = 0; passed < minutes * 2; passed++) yield* TestClock.adjust("30 seconds");
      });
    let opened = false;
    const answered = yield* Effect.forkScoped(
      answering(call, (response) =>
        Effect.gen(function* () {
          const reader = response.body!.getReader();
          const next = Effect.promise(() => reader.read());
          const readOn = Effect.promise(async () => {
            while (!(await reader.read()).done);
            return "whole";
          }).pipe(Effect.catchCause(() => Effect.succeed("broken")));
          let sent = 0;
          let most = yield* held;
          if (stops === "stalls at the opening") {
            yield* next;
            opened = true;
            yield* pass(30);
            return { most, sent, stalled: yield* held, end: yield* readOn };
          }
          for (let at = 1; ; at++) {
            const { done, value } = yield* next;
            if (done) return { most, sent, end: "whole" };
            sent += value.byteLength;
            if (at % 100 === 0) most = Math.max(most, yield* held);
            if (stops === "reads slowly" && at < 90) yield* pass(1.5);
            if (stops === "never" || stops === "reads slowly" || sent < 5_000_000) continue;
            if (stops === "leaves") {
              yield* Effect.promise(() => reader.cancel());
              return { most, sent, end: "left" };
            }
            yield* pass(21);
            return { most, sent, stalled: yield* held, end: yield* readOn };
          }
        }),
      ),
      { startImmediately: true },
    );
    while (stops === "stalls at the opening" && !opened) {
      yield* TestClock.adjust("1 second");
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
    }
    const seen = yield* Fiber.join(answered);
    return { ...seen, after: yield* held };
  }).pipe(Effect.scoped);

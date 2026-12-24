import { Effect, Fiber, Queue, Stream } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { withKeepAlive } from "../src/implementation/keep-alive.ts";

export interface SentPart {
  readonly text: string;
  readonly after: number;
}

export const readWithKeepAlives = (type: string, parts: ReadonlyArray<SentPart>) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Uint8Array>();
    const { body } = withKeepAlive(
      HttpServerResponse.empty().pipe(
        HttpServerResponse.setBody(HttpBody.stream(Stream.fromQueue(queue), type)),
        HttpServerResponse.setHeader("content-type", type),
      ),
    );
    if (!(body instanceof HttpBody.Stream)) return yield* Effect.die("the answer has no stream");
    const seen: Array<string> = [];
    const reader = yield* Effect.forkChild(
      Stream.runForEach(body.stream, (piece) =>
        Effect.sync(() => {
          seen.push(new TextDecoder().decode(piece));
        }),
      ),
      { startImmediately: true },
    );
    const quiet: Array<{
      readonly after: number;
      readonly sent: string;
      readonly beats: string[];
    }> = [];
    let sent = "";
    for (const { text, after } of parts) {
      const from = seen.length;
      for (let passed = 0; passed < after; passed += 1_000) yield* TestClock.adjust(1_000);
      quiet.push({ after, sent, beats: seen.slice(from) });
      yield* Queue.offer(queue, new TextEncoder().encode(text));
      yield* TestClock.adjust(0);
      sent += text;
    }
    yield* Fiber.interrupt(reader);
    const atLeaving = seen.length;
    yield* TestClock.adjust(60_000);
    return { seen, sent, quiet, afterLeaving: seen.length - atLeaving };
  });

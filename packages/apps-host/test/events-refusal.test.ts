import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { refusedEventsBodyBytes } from "@executor-js/apps-host/contracts/limits";
import { Effect, Schema } from "effect";
import { refuseAppEvents } from "../src/node/events-answer.ts";
import declarations from "./events-refusal.verifies.ts";

const mebibyte = 1024 * 1024;
const chunkBytes = 64 * 1024;
const mostEverRead = refusedEventsBodyBytes + 4 * chunkBytes;
const message = "Event subscriptions are not held at an app's own address.";

const Refusal = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Unknown,
  error: Schema.Struct({ code: Schema.Number, message: Schema.String }),
});

const largeEventsRequest = (sentBytes: number) => {
  const pulled = { bytes: 0 };
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `{"jsonrpc":"2.0","id":7,"method":"events/subscribe","params":{"x":"`,
  );
  const filler = encoder.encode("a".repeat(chunkBytes));
  const tail = encoder.encode(`"}}`);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk =
        pulled.bytes === 0
          ? head
          : pulled.bytes + filler.length + tail.length >= sentBytes
            ? tail
            : filler;
      pulled.bytes += chunk.length;
      controller.enqueue(chunk);
      if (chunk === tail) controller.close();
    },
  });
  const init: RequestInit & { readonly duplex: "half" } = {
    method: "POST",
    headers: { "content-type": "application/json", "mcp-method": "events/subscribe" },
    body,
    duplex: "half",
  };
  return { request: new Request("https://app.example.com/mcp", init), pulled };
};

tests(declarations, {
  "oversized-events-request-refused-unread": property(
    { sent: Schema.Literals([1, 8, 32]) },
    ({ sent }) =>
      Effect.gen(function* () {
        const { request, pulled } = largeEventsRequest(sent * mebibyte);
        const response = yield* refuseAppEvents(request, message);
        const body = yield* Effect.promise(() => response.text()).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))),
        );
        expect(response.status).toBe(413);
        expect(body.id).toBeNull();
        expect(body.error).toEqual({ code: -32600, message });
        expect(pulled.bytes).toBeLessThanOrEqual(mostEverRead);
      }),
    { runs: 3, maxShrinks: 2 },
  ),
});

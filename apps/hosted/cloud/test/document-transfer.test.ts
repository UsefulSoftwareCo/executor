import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { sendDocument } from "../src/implementation/document-transfer.ts";
import { startDocumentWorkers } from "../testing/document-transfer/workerd.ts";
import declarations from "./document-transfer.verifies.ts";

const Chunk = Schema.String.check(Schema.isPattern(/^[a-z<>/ ]{0,40}$/u));

let rendered = 0;

tests(declarations, {
  "dashboard-render-ends-cleanly": property(
    {
      status: Schema.Literals([200, 404, 500]),
      hasBody: Schema.Boolean,
      chunks: Schema.Array(Chunk).check(Schema.isBetweenLength(1, 6)),
      chunkDelay: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
      readDelay: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 80 })),
    },
    (document, { setup: workers }) =>
      Effect.gen(function* () {
        const result = sendDocument(
          new Response("rendered", { status: document.status }),
          new WritableStream(),
        );
        expect(result.head).toEqual({
          status: document.status,
          statusText: "",
          headers: [["content-type", "text/plain;charset=UTF-8"]],
          hasBody: true,
        });
        yield* Effect.promise(() => result.sent);
        for (const pairing of ["upgraded", "old-api", "old-dashboard"] as const) {
          rendered += 1;
          const spec = { ...document, pairing, id: `${pairing}-${rendered}` };
          const response = yield* Effect.promise(() => workers.fetch(spec));
          const body = yield* Effect.promise(() =>
            response.text().catch((cause: unknown) => `unreadable: ${String(cause)}`),
          );
          expect([response.status, response.headers.get("x-document"), body]).toEqual([
            spec.status,
            spec.id,
            spec.hasBody
              ? spec.chunks.map((chunk, index) => `${chunk}|${spec.id}:${index}`).join("")
              : "",
          ]);
          expect(response.headers.get("x-rendered-status")).toBe("Rendered");
          expect(response.headers.get("x-rendered-body")).toBe(String(spec.hasBody));
          if (pairing === "upgraded") {
            const recorded = yield* Effect.promise(() => workers.outcome(spec.id));
            expect(recorded).toEqual({ id: spec.id, outcome: "ok", exceptions: [] });
          }
        }
      }),
    {
      runs: 20,
      setup: Effect.acquireRelease(
        Effect.promise(() => startDocumentWorkers()),
        (workers) => Effect.promise(() => workers.stop()),
      ),
    },
  ),
});

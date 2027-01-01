import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { supervisedCall } from "../src/implementation/supervised-calls.ts";
import {
  deliveredApp,
  mostBytes as most,
  tracedDelivery,
} from "../testing/turned-away-deliveries.ts";
import declarations from "./webhook-path.verifies.ts";

const Operation = Schema.Literals([
  "webhook-handle",
  "webhook-register",
  "webhook-unregister",
  "webhook-validate",
  "webhook-complete",
  "webhooks",
  "call",
  "query",
  "mutate",
  "migrate",
]);

tests(declarations, {
  "deliveries-are-prepared-elsewhere": property(
    { operation: Operation, object: Schema.Literals(["answers", "cannot run it", "fails"]) },
    ({ operation, object }) =>
      Effect.gen(function* () {
        const asked: Array<"object" | "worker"> = [];
        const answer = yield* supervisedCall(
          { operation },
          {
            object: Effect.suspend(() => {
              asked.push("object");
              if (object === "fails") return Effect.fail("object failed" as const);
              return Effect.succeed(object === "answers" ? "from the object" : undefined);
            }),
            preparingWorker: Effect.sync(() => {
              asked.push("worker");
              return "from the worker";
            }),
          },
        ).pipe(Effect.catch(() => Effect.succeed("failed")));
        const expected =
          operation === "webhook-handle"
            ? { asked: ["worker"], answer: "from the worker" }
            : {
                answers: { asked: ["object"], answer: "from the object" },
                "cannot run it": { asked: ["object", "worker"], answer: "from the worker" },
                fails: { asked: ["object"], answer: "failed" },
              }[object];
        expect({ asked, answer }).toEqual(expected);
      }),
  ),
  "only-the-size-is-recorded": property({}, () =>
    Effect.gen(function* () {
      const said = "what the sender said ";
      for (const bytes of [0, 1, 200_000, most, most + 1]) {
        const body = new TextEncoder().encode(said.repeat(Math.ceil(bytes / said.length)));
        const { status, size, refused, attributes } = yield* tracedDelivery(body.slice(0, bytes));
        expect([status, size, refused]).toEqual(
          bytes > most ? [413, bytes, deliveredApp] : [204, bytes, false],
        );
        expect(JSON.stringify(attributes)).not.toContain(said.trim());
      }
      for (const announced of ["-2", "1.5", "many"]) {
        const refused = yield* tracedDelivery(new Uint8Array(most + 1), announced);
        expect([refused.status, refused.size]).toEqual([413, undefined]);
      }
    }),
  ),
});

import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Schema, Tracer } from "effect";
import { serveAppRunner } from "../src/implementation/remote-app-runner.ts";
import declarations from "./large-answer-size.verifies.ts";

const trace = "0af7651916cd43dd8448eb211c80319c";
const caller = "b7ad6b7169203331";
const limit = 1_000_000;
const envelope = JSON.stringify({ ok: true, value: "" }).length;
const invocation = JSON.stringify({
  app: "app_notes",
  build: "bld_notes",
  database: false,
  command: { operation: "skills" },
  accounts: { app: {}, user: {} },
  headers: { traceparent: `00-${trace}-${caller}-01` },
  elicitation: false,
  workflowControls: false,
});
const capabilities = {
  load: async () => "",
  elicit: null,
  controls: null,
  workflow: null,
} as unknown as Parameters<ReturnType<typeof serveAppRunner>["invoke"]>[1];

tests(declarations, {
  "large-answers-are-measured-before-they-leave": property(
    {
      chars: Schema.Literals([10, limit - envelope - 1, limit - envelope, 3_000_000]),
      text: Schema.Literals(["plain ", "客户询问 "]),
    },
    ({ chars, text }) =>
      Effect.gen(function* () {
        const ended: Array<Tracer.Span> = [];
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (at, exit) => {
              ended.push(span);
              end(at, exit);
            };
            return span;
          },
        });
        const answered = yield* serveAppRunner(
          {
            invoke: () => Effect.succeed("".padEnd(chars, text)),
            declare: () => Effect.die("unused"),
          },
          () => Effect.die("unused"),
        )
          .invoke(invocation, capabilities)
          .pipe(
            Effect.map((sent) => (typeof sent === "string" ? sent.length : sent.chars)),
            Effect.withTracer(tracer),
          );

        const sizes = ended.filter((span) => span.name === "runtime.app.answer.large");
        expect(sizes.length).toBe(chars < limit - envelope ? 0 : 1);
        for (const span of sizes) {
          expect(span.traceId).toBe(trace);
          expect(Option.map(span.parent, ({ spanId }) => spanId)).toEqual(Option.some(caller));
          expect(Object.fromEntries(span.attributes)).toEqual({
            "executor.app.id": "app_notes",
            "executor.answer.chars": answered,
            "executor.answer.bytes": answered * (text === "plain " ? 1 : 2),
          });
        }
      }),
    { runs: 24 },
  ),
});

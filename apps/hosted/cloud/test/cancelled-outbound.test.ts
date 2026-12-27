import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Context, Effect, Tracer } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
import { answerFor } from "../src/implementation/app-egress.ts";
import declarations from "./cancelled-outbound.verifies.ts";

type Ending = "cancelled" | "not sent" | number;

const recorded = (ending: Ending) =>
  Effect.gen(function* () {
    const caller = new AbortController();
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    let reports = 0;
    const fetch = async () => {
      if (typeof ending === "number") return new Response(null, { status: ending });
      if (ending === "not sent") throw new Error("Network connection lost.");
      caller.abort();
      throw caller.signal.reason;
    };
    const handler = HttpEffect.toWebHandlerWith(Context.make(Tracer.Tracer, tracer))(
      answerFor(caller.signal, fetch, () =>
        Effect.sync(() => {
          reports += 1;
        }),
      ).pipe(Effect.map((answer) => HttpServerResponse.raw(answer, { status: answer.status }))),
    );
    const answer = yield* Effect.promise(() => handler(new Request("https://service.example/")));
    return {
      answered: answer.status,
      recorded: spans.map(({ attributes, status }) => ({
        status: attributes.get("http.response.status_code"),
        error: status._tag === "Ended" && status.exit._tag === "Failure",
      })),
      reports,
    };
  });

tests(declarations, {
  "a-cancelled-request-is-recorded-as-499": property({}, () =>
    Effect.gen(function* () {
      for (const status of [200, 404, 500, 503])
        expect(yield* recorded(status)).toEqual({
          answered: status,
          recorded: [{ status, error: status >= 500 }],
          reports: 0,
        });
      expect(yield* recorded("not sent")).toEqual({
        answered: 502,
        recorded: [{ status: 502, error: true }],
        reports: 1,
      });
      expect(yield* recorded("cancelled")).toEqual({
        answered: 499,
        recorded: [{ status: 499, error: false }],
        reports: 0,
      });
    }),
  ),
});

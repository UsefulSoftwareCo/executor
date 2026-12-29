import { Cause, Effect, Random, Schema } from "effect";
import { reportCloudFailure, withCloudSentry } from "../src/implementation/error-reporting.ts";

const Report = Schema.Struct({ tags: Schema.Record(Schema.String, Schema.Unknown) });

const evenlySpread = () => {
  let drawn = 0;
  const next = () => (drawn++ % 100) / 100;
  return { nextIntUnsafe: next, nextDoubleUnsafe: next };
};

export const sentReports = (fail: () => unknown, times: number) =>
  Effect.gen(function* () {
    const sent: Array<typeof Report.Type> = [];
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const real = globalThis.fetch;
        globalThis.fetch = async (_url, init) => {
          const [, , event] = (await new Response(init?.body ?? null).text()).split("\n");
          sent.push(Schema.decodeUnknownSync(Schema.fromJsonString(Report))(event));
          return new Response("{}");
        };
        return real;
      }),
      (real) =>
        Effect.sync(() => {
          globalThis.fetch = real;
        }),
    );
    yield* withCloudSentry(
      Effect.forEach(
        Array.from({ length: times }),
        () => Effect.suspend(() => reportCloudFailure(Cause.fail(fail()))),
        { discard: true },
      ),
      Effect.succeed({
        dsn: "https://key@sentry.invalid/1",
        environment: "verification",
        release: "test",
      }),
    ).pipe(Effect.scoped, Effect.provideService(Random.Random, evenlySpread()));
    return sent;
  }).pipe(Effect.scoped);

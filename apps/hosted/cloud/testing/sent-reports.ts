import { Cause, Effect, Random, Schema } from "effect";
import { reportCloudFailure, withCloudSentry } from "../src/implementation/error-reporting.ts";

const Report = Schema.Struct({
  tags: Schema.Record(Schema.String, Schema.Unknown),
  exception: Schema.Struct({
    values: Schema.Array(Schema.Struct({ type: Schema.String, value: Schema.String })),
  }),
});

const evenlySpread = () => {
  let drawn = 0;
  const next = () => (drawn++ % 100) / 100;
  return { nextIntUnsafe: next, nextDoubleUnsafe: next };
};

export const reportsDuring = <E, R>(work: Effect.Effect<void, E, R>) =>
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
      work,
      Effect.succeed({
        dsn: "https://key@sentry.invalid/1",
        environment: "verification",
        release: "test",
      }),
    ).pipe(Effect.scoped, Effect.provideService(Random.Random, evenlySpread()));
    return sent;
  }).pipe(Effect.scoped);

export const sentReports = (fail: () => unknown, times: number) =>
  reportsDuring(
    Effect.forEach(
      Array.from({ length: times }),
      () => Effect.suspend(() => reportCloudFailure(Cause.fail(fail()))),
      { discard: true },
    ),
  );

import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { makeTelemetry } from "../../apps-next/src/internal/telemetry.ts";
import declarations from "./runtime-host-requests.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

type TelemetryBatch = NonNullable<ReturnType<ReturnType<typeof makeTelemetry>["take"]>>;

const notes = Arbitrary.all({ max: between(2, 40), count: between(0, 45) });

tests(declarations, {
  "telemetry-waits-for-answers": property(
    { notes },
    ({ notes: { max, count } }) =>
      Effect.gen(function* () {
        const telemetry = makeTelemetry({ maxBuffered: max });
        const written = Array.from({ length: count }, (_, index) => `line ${index}`);
        for (const line of written) telemetry.note(line);
        const exported: Array<TelemetryBatch> = [];
        yield* Effect.promise(() =>
          telemetry.relieve({
            export: async (batch) => {
              exported.push(batch);
            },
          }),
        );
        const kept = written.slice(Math.max(0, count - max));
        const dropped = count - kept.length;
        const pressing = kept.length >= max / 2 || dropped > 0;
        const lines = (batch: TelemetryBatch | undefined) =>
          batch?.logs.map((log) => log.message.join(" ")) ?? [];
        const left = telemetry.take();
        const [sent, ...more] = exported;
        if (pressing) {
          if (sent === undefined || more.length > 0 || left !== undefined)
            return yield* new Violation({
              message: `${kept.length} of ${max} lines with ${dropped} dropped made ${exported.length} exports and left ${lines(left).length} lines`,
            });
          if (JSON.stringify(lines(sent)) !== JSON.stringify(kept) || sent.dropped !== dropped)
            return yield* new Violation({
              message: `the export carried ${JSON.stringify(lines(sent))} with ${sent.dropped} dropped, not ${JSON.stringify(kept)} with ${dropped}`,
            });
          return;
        }
        if (exported.length > 0)
          return yield* new Violation({
            message: `${kept.length} of ${max} lines went to the host in ${exported.length} exports of the app's own`,
          });
        if (JSON.stringify(lines(left)) !== JSON.stringify(kept) || (left?.dropped ?? 0) !== 0)
          return yield* new Violation({
            message: `the answer would carry ${JSON.stringify(lines(left))}, not ${JSON.stringify(kept)}`,
          });
      }),
    { runs: 500 },
  ),
});

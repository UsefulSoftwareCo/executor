import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Refusal = Schema.Struct({ admitted: Schema.Boolean, retryAfterSeconds: Schema.Number });
const Observed = Schema.Struct({
  limits: Schema.Struct({
    requestsPerMinute: Schema.Number,
    writesPerMinute: Schema.Number,
    trackedAddresses: Schema.Number,
  }),
  readsAdmitted: Schema.Number,
  readRefusal: Refusal,
  otherAddress: Schema.Boolean,
  otherApp: Schema.Boolean,
  writesAdmitted: Schema.Number,
  writeRefusal: Refusal,
  readsWhileWritesSpent: Schema.Boolean,
  writesAfterSixSeconds: Schema.Number,
  readsAfterAMinute: Schema.Number,
  crowdAdmitsAFourth: Schema.Boolean,
  fullRefusesANewAddress: Schema.Union([
    Refusal,
    Schema.Struct({ admitted: Schema.Literal(true) }),
  ]),
  fullStillAdmitsAKnownAddress: Schema.Boolean,
  unlimited: Schema.Boolean,
});

layer(NodeServices.layer, { excludeTestServices: true })("public rate limit", (it) => {
  it.effect("limits each app and address to 60 requests a minute and 10 writes", () =>
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const output = yield* processes.string(
        ChildProcess.make("node", ["packages/apps-host/testing/rate-limit.ts"]),
      );
      const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Observed))(
        output.trim().split("\n").at(-1) ?? "",
      );
      expect(observed).toEqual({
        limits: { requestsPerMinute: 60, writesPerMinute: 10, trackedAddresses: 10_000 },
        readsAdmitted: 60,
        readRefusal: { admitted: false, retryAfterSeconds: 1 },
        otherAddress: true,
        otherApp: true,
        writesAdmitted: 10,
        writeRefusal: { admitted: false, retryAfterSeconds: 6 },
        readsWhileWritesSpent: true,
        writesAfterSixSeconds: 1,
        readsAfterAMinute: 60,
        crowdAdmitsAFourth: true,
        fullRefusesANewAddress: { admitted: false, retryAfterSeconds: 1 },
        fullStillAdmitsAKnownAddress: true,
        unlimited: true,
      });
    }),
  );
});

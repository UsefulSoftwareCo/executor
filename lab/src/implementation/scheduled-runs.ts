import { Effect, Schedule, Schema } from "effect";
import { TestClock } from "effect/testing";
import { type HttpClient, HttpClientResponse } from "effect/http";
import { JourneyStepFailed, journeyDefaults } from "../contracts/journey.ts";
import { scaled } from "../contracts/time-scale.ts";

const Runs = Schema.Array(
  Schema.Struct({ status: Schema.String, failure: Schema.NullOr(Schema.String) }),
);

export const scheduledRunsEnded = (
  administrator: HttpClient.HttpClient,
  app: string,
  count: number,
) => {
  const read = administrator
    .get(`/dashboard/api/scheduled-runs?app=${app}`)
    .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Runs)), Effect.scoped);
  return Effect.repeat(read, {
    schedule: Schedule.spaced("100 millis"),
    until: (runs) => runs.length >= count && runs.every(({ status }) => status !== "running"),
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
      orElse: () =>
        Effect.flatMap(read, (runs) =>
          Effect.fail(
            new JourneyStepFailed({
              surface: "api",
              step: `wait until ${count} scheduled runs have ended`,
              detail: `after ${scaled(journeyDefaults.stepWithinSeconds)} seconds the runs were ${JSON.stringify(runs)}`,
            }),
          ),
        ),
    }),
    TestClock.withLive,
  );
};

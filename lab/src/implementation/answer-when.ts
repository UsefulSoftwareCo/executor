import { Effect, Schedule, type Schema } from "effect";
import { TestClock } from "effect/testing";
import { type HttpClient, HttpClientResponse } from "effect/http";
import { JourneyStepFailed, journeyDefaults } from "../contracts/journey.ts";
import { scaled } from "../contracts/time-scale.ts";

export const answerWhen = <A>(
  client: HttpClient.HttpClient,
  path: string,
  answer: Schema.Decoder<A>,
  until: (answer: A) => boolean,
) => {
  const read = client
    .get(path)
    .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(answer)), Effect.scoped);
  return Effect.repeat(read, { schedule: Schedule.spaced("100 millis"), until }).pipe(
    Effect.timeoutOrElse({
      duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
      orElse: () =>
        Effect.flatMap(read, (last) =>
          Effect.fail(
            new JourneyStepFailed({
              surface: "api",
              step: `wait for ${path}`,
              detail: `the last answer was ${JSON.stringify(last)}`,
            }),
          ),
        ),
    }),
    TestClock.withLive,
  );
};

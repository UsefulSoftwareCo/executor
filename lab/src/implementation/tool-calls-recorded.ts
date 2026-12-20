import { Cookies, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Effect, Schedule, Schema } from "effect";
import { JourneyStepFailed, journeyDefaults } from "../contracts/journey.ts";
import { scaled } from "../contracts/time-scale.ts";
import { freshConnectionHttpClient } from "./fresh-connections.ts";
import { clientAddressHeaders, type HostedSession } from "./hosted.ts";

export interface RecordedApp {
  readonly id: string;
  readonly name: string;
}

const Listed = Schema.Struct({ items: Schema.Array(Schema.Struct({ status: Schema.String })) });

const tally = (statuses: ReadonlyArray<string>) =>
  statuses.length === 0 ? "no calls" : [...statuses].sort().join(", ");

export const untilListed = <E, R>(
  read: Effect.Effect<ReadonlyArray<string>, E, R>,
  app: RecordedApp,
  statuses: ReadonlyArray<string>,
) => {
  const expected = tally(statuses);
  const step = `wait until the tool call log lists ${app.name}'s calls`;
  const listed = read.pipe(Effect.map(tally));
  return Effect.repeat(listed, {
    schedule: Schedule.spaced("100 millis"),
    until: (seen) => seen === expected,
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
      orElse: () =>
        listed.pipe(
          Effect.flatMap((seen) =>
            Effect.fail(
              new JourneyStepFailed({
                surface: "api",
                step,
                detail: `after ${scaled(journeyDefaults.stepWithinSeconds)} seconds the tool call log listed ${seen} for ${app.name}, not ${expected}`,
              }),
            ),
          ),
        ),
    }),
    Effect.asVoid,
  );
};

export const callsRecorded = (options: {
  readonly baseUrl: string;
  readonly session: HostedSession;
  readonly app: RecordedApp;
  readonly statuses: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
    const { session, app } = options;
    const read = http
      .execute(
        HttpClientRequest.get(
          `${options.baseUrl}/api/organizations/${session.organization.id}/tool-calls`,
        ).pipe(
          HttpClientRequest.setUrlParams({ app: app.id, limit: "200" }),
          HttpClientRequest.setHeaders({
            cookie: Cookies.toCookieHeader(session.cookies),
            origin: options.baseUrl,
            ...clientAddressHeaders(session.from),
          }),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(Listed)),
        Effect.map((page) => page.items.map((call) => call.status)),
        Effect.mapError(
          (error) =>
            new JourneyStepFailed({
              surface: "api",
              step: `read ${app.name}'s calls from the tool call log`,
              detail: error.message,
            }),
        ),
      );
    return yield* untilListed(read, app, options.statuses);
  });

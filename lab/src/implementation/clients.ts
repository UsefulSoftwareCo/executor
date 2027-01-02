import { Duration, Effect, Exit } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ClockHang, hangAfter, requestHeader } from "../contracts/clock.ts";
import type { ControlledClock } from "./controlled-clock.ts";

export const liveHang = <A, E, R>(effect: Effect.Effect<A, E, R>, onHang: () => ClockHang) =>
  Effect.raceFirst(
    effect,
    Effect.callback<never>((resume) => {
      const timer = setTimeout(() => resume(Effect.die(onHang())), Duration.toMillis(hangAfter));
      timer.unref();
      return Effect.sync(() => clearTimeout(timer));
    }),
  );

export const trackedClient = (clock: ControlledClock, client: HttpClient.HttpClient) => {
  const requests = new Map<
    string,
    {
      readonly label: string;
      readonly done: Effect.Effect<void>;
      readonly givenUp: Effect.Effect<void>;
    }
  >();
  return client.pipe(
    HttpClient.mapRequestEffect((request) =>
      Effect.gen(function* () {
        const label = `${request.method} ${new URL(request.url, "http://lab.invalid").pathname}`;
        const tracked = yield* clock.track(label);
        requests.set(tracked.id, { ...tracked, label: `${tracked.id} ${label}` });
        return HttpClientRequest.setHeader(request, requestHeader, tracked.id);
      }),
    ),
    HttpClient.transform((response, request) => {
      const id = request.headers[requestHeader] ?? "";
      const entry = requests.get(id);
      return liveHang(
        response,
        () =>
          new ClockHang({
            waitingFor: `the response to ${entry?.label ?? request.url}`,
            detail: [
              "If its handler waits on the clock, start the request in a fiber (Effect.forkChild) and advance host.clock; awaiting it first never finishes.",
            ],
          }),
      ).pipe(
        Effect.onExit((exit) =>
          Effect.suspend(() => {
            requests.delete(id);
            return (Exit.isSuccess(exit) ? entry?.done : entry?.givenUp) ?? Effect.void;
          }),
        ),
      );
    }),
  );
};

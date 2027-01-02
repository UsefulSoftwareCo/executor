import { Effect, Option, Schedule, Schema, Stream } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";

export class LiveConnectionLost extends Schema.TaggedError<LiveConnectionLost>()(
  "LiveConnectionLost",
  {},
) {}

// external: Every visibility change invalidates the old read, even if the browser delivers
// both events before the dashboard draws. The server rendering the page always reads once.
export const visibility = Atom.readable((get) => {
  if (typeof document === "undefined") return { hidden: false, returned: false };
  const hidden = () => document.visibilityState === "hidden";
  const change = () => get.setSelf({ hidden: hidden(), returned: true });
  document.addEventListener("visibilitychange", change);
  get.addFinalizer(() => document.removeEventListener("visibilitychange", change));
  return { hidden: hidden(), returned: false };
});

const transient = new Set([
  "AppProviderFailed",
  "OAuthRenewalFailed",
  "StorageError",
  "ToolDiscoveryTimedOut",
  "ToolListingBusy",
  "ToolListingTimedOut",
]);

class RetryRead extends Schema.TaggedError<RetryRead>()("RetryRead", {}) {}

// external: On return give an outage ten seconds in total, including time spent reconnecting.
// Keep listening after the deadline so a server that comes back can still update the page.
export const onReturn = <A, Q extends { readonly _tag: string }, E, R>(
  live: Stream.Stream<AsyncResult.AsyncResult<A, Q>, E, R>,
) =>
  Stream.suspend(() => {
    let waiting = true;
    let last: AsyncResult.AsyncResult<A, Q | LiveConnectionLost> = AsyncResult.fail(
      new LiveConnectionLost(),
    );
    const deadline = Stream.fromEffect(Effect.sleep("10 seconds")).pipe(
      Stream.flatMap(() => {
        if (!waiting) return Stream.empty;
        waiting = false;
        return Stream.make(last);
      }),
    );
    return live.pipe(
      Stream.mapEffect((result) => {
        if (
          waiting &&
          AsyncResult.isFailure(result) &&
          Option.exists(AsyncResult.error(result), (error) => transient.has(error._tag))
        ) {
          last = result;
          return Effect.fail(new RetryRead());
        }
        waiting = false;
        return Effect.succeed(result);
      }),
      Stream.retry(
        Schedule.spaced("1 second").pipe(
          Schedule.while(({ input }) => Schema.is(RetryRead)(input)),
        ),
      ),
      Stream.catchIf(Schema.is(RetryRead), () => Stream.empty),
      Stream.merge(deadline, { haltStrategy: "left" }),
    );
  });

// external: Hidden tabs give the browser's six connections back. Only the app's title
// needs a periodic read. A slow read gives up its connection too.
export const whileHidden = <A, Q, E, R>(
  live: Stream.Stream<AsyncResult.AsyncResult<A, Q>, E, R>,
  title: boolean,
) =>
  title
    ? live.pipe(
        Stream.filter(AsyncResult.isSuccess),
        Stream.take(1),
        Stream.timeout("5 seconds"),
        Stream.ignore,
        Stream.repeat(Schedule.spaced("15 seconds")),
      )
    : Stream.never;

/**
 * Refresh on data change, with no code from the author.
 *
 * Executor tells an open page each time the app's data changed, over
 * `/_executor/changes` (server-sent events). Every query made with
 * `client(Api)` carries {@link dataKey}, and every `change` invalidates it, so
 * whatever is on screen fetches again. It is coarse on purpose: one key for
 * the whole app.
 *
 * After a reconnect the page may have missed a change, so it refreshes then
 * too. When a new version of the app takes traffic, or the person's sign-in
 * ended, the page reloads as soon as nothing they typed would be lost.
 */
import { Cause, Context, Effect, Layer, Queue, Stream } from "effect";
import { HttpClient } from "effect/http";
import { Atom, Reactivity } from "effect/reactivity";
import { PageRequestFailed } from "./errors.ts";
import { pageHttpClient, PageOrigin } from "./http.ts";
import { CHANGE_EVENT, CHANGES_PATH, DEPLOYED_EVENT, SESSION_PATH } from "./paths.ts";
import { OnDeployed } from "./reload.ts";

export { OnDeployed } from "./reload.ts";

/** The reactivity key every query from `client(Api)` carries. Invalidate it to refresh everything on screen. */
export const dataKey = "apps/page/data" as const;

export type ChangeEvent =
  | { readonly _tag: "Changed" }
  | { readonly _tag: "Deployed" }
  | { readonly _tag: "Reconnected" };

/** The part of the browser's `EventSource` this module uses. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  close(): void;
}

export type EventSourceConstructor = new (url: string) => EventSourceLike;

/** The browser's `EventSource`. Set it only in tests. */
export const EventSourceImpl = Context.Reference<EventSourceConstructor | undefined>(
  "apps/page/EventSource",
  {
    defaultValue: () => (globalThis as { EventSource?: EventSourceConstructor }).EventSource,
  },
);

const CLOSED = 2;

/**
 * The events on `/_executor/changes`, while the stream is consumed. The
 * browser reconnects by itself after a dropped connection; the stream fails
 * only when Executor refuses it for good (the connection is closed).
 */
export const events: Stream.Stream<ChangeEvent, PageRequestFailed> = Stream.callback<
  ChangeEvent,
  PageRequestFailed
>((queue) =>
  Effect.gen(function* () {
    const Impl = yield* EventSourceImpl;
    const origin = yield* PageOrigin;
    if (Impl === undefined) {
      return yield* new PageRequestFailed({ message: "This browser has no EventSource" });
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const source = new Impl(`${origin}${CHANGES_PATH}`);
        let opened = false;
        source.addEventListener("open", () => {
          if (opened) Queue.offerUnsafe(queue, { _tag: "Reconnected" });
          opened = true;
        });
        source.addEventListener(CHANGE_EVENT, () => Queue.offerUnsafe(queue, { _tag: "Changed" }));
        source.addEventListener(DEPLOYED_EVENT, () =>
          Queue.offerUnsafe(queue, { _tag: "Deployed" }),
        );
        source.addEventListener("error", () => {
          if (source.readyState === CLOSED) {
            Queue.failCauseUnsafe(
              queue,
              Cause.fail(
                new PageRequestFailed({ message: "Executor closed the page's change stream" }),
              ),
            );
          }
        });
        return source;
      }),
      (source) => Effect.sync(() => source.close()),
    );
  }),
);

/** {@link pageHttpClient} starts the page again when this is refused because the sign-in ended. */
const askSession = HttpClient.HttpClient.pipe(
  Effect.flatMap((client) => client.get(SESSION_PATH)),
  Effect.ignore,
);

/**
 * Follows {@link events} for as long as it is in use: invalidates
 * {@link dataKey} on a change or a reconnect, and runs {@link OnDeployed} on a
 * deploy. When Executor closed the stream because the sign-in ended, the page
 * starts again too. A page that cannot follow changes still works; it just does
 * not refresh by itself, so any other failure is logged, not raised.
 */
export const follow: Effect.Effect<void, never, Reactivity.Reactivity> = Effect.gen(function* () {
  const onDeployed = yield* OnDeployed;
  yield* events.pipe(
    Stream.runForEach((event): Effect.Effect<void, never, Reactivity.Reactivity> =>
      event._tag === "Deployed"
        ? Effect.asVoid(Effect.forkDetach(onDeployed))
        : Reactivity.invalidate([dataKey]),
    ),
    Effect.catch((error) =>
      Effect.andThen(
        askSession,
        Effect.logWarning("apps/page: not following data changes", error.message),
      ),
    ),
  );
}).pipe(Effect.scoped, Effect.provide(pageHttpClient));

/** {@link follow} in the background, for as long as the layer is in use. */
export const layer: Layer.Layer<never, never, Reactivity.Reactivity> = Layer.effectDiscard(
  Effect.forkScoped(follow),
);

const runtime = Atom.runtime(layer);

/**
 * Mounted by every query from `client(Api)`. While anything on screen is
 * mounted, one change stream is open; when nothing is, it closes.
 */
export const changes: Atom.Atom<unknown> = runtime.atom(Effect.void);

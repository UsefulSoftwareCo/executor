import { Context, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

/** The page's own origin: the app's address. Set it only in tests. */
export const PageOrigin = Context.Reference<string>("apps/page/PageOrigin", {
  defaultValue: () => globalThis.location?.origin ?? "http://localhost",
});

/**
 * Effect's fetch client, aimed at the app's own address. The browser sends the
 * app's session cookie with every same-origin request, and the `Origin` header
 * Executor checks on anything but a `GET`.
 *
 * While a write the page sent (anything but a `GET` or a `HEAD`) is still in
 * flight, leaving or reloading the page asks the person first, as the browser
 * does for an unsaved form.
 */
export const pageHttpClient: Layer.Layer<HttpClient.HttpClient> = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const origin = yield* PageOrigin;
    const client = yield* HttpClient.HttpClient;
    const writes = { pending: 0 };
    const warnOnLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const heldWhileWriting = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          if (writes.pending++ === 0) globalThis.addEventListener?.("beforeunload", warnOnLeave);
        }),
        () => effect,
        () =>
          Effect.sync(() => {
            if (--writes.pending === 0)
              globalThis.removeEventListener?.("beforeunload", warnOnLeave);
          }),
      );
    return HttpClient.mapRequest(client, HttpClientRequest.prependUrl(origin)).pipe(
      HttpClient.transform((response, request) =>
        request.method === "GET" || request.method === "HEAD"
          ? response
          : heldWhileWriting(response),
      ),
    );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

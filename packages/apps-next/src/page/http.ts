import { Context, Effect, Layer, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  followTyping,
  OnDeployed,
  signInEnded,
  takeSignInTurn,
  typingSent,
  unsentText,
  writes,
} from "./reload.ts";

/** The page's own origin: the app's address. Set it only in tests. */
export const PageOrigin = Context.Reference<string>("apps/page/PageOrigin", {
  defaultValue: () => globalThis.location?.origin ?? "http://localhost",
});

/** The reads the document asked for with `<link rel="preload" as="fetch">`, by URL. */
const preloadedReads = () =>
  new Set(
    Array.from(
      globalThis.document?.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="fetch"]') ??
        [],
      (link) => link.href,
    ),
  );

/**
 * Effect's fetch client, aimed at the app's own address. The browser sends the
 * app's session cookie with every same-origin request, and the `Origin` header
 * Executor checks on anything but a `GET`.
 *
 * The first read of a URL that `ui/index.html` preloads carries no tracing
 * headers: Firefox reuses the preloaded answer only for a request without them.
 *
 * While a write the page sent (anything but a `GET` or a `HEAD`) is still in
 * flight, leaving or reloading the page asks the person first, as the browser
 * does for an unsaved form.
 *
 * When Executor refuses a request because the sign-in ended, the page starts
 * again through sign-in, keeping what is on screen until then. If the person has
 * typed something they have not sent, the app hears of the refusal instead, and
 * the page waits with starting again. It does so at most once a minute.
 */
export const pageHttpClient: Layer.Layer<HttpClient.HttpClient> = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const origin = yield* PageOrigin;
    yield* followTyping;
    const preloaded = preloadedReads();
    const client = HttpClient.transform(yield* HttpClient.HttpClient, (response, request) => {
      const url = Option.getOrUndefined(HttpClientRequest.toUrl(request))?.href;
      return request.method === "GET" && url !== undefined && preloaded.delete(url)
        ? Effect.provideService(response, HttpClient.TracerPropagationEnabled, false)
        : response;
    });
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
    const onDeployed = yield* OnDeployed;
    const own = HttpClient.mapRequest(client, HttpClientRequest.prependUrl(origin));
    const ended = signInEnded.pipe(Effect.provideService(HttpClient.HttpClient, own));
    const startAgain = Effect.gen(function* () {
      if (!(yield* ended) || !(yield* takeSignInTurn)) return;
      if (yield* unsentText) return yield* Effect.asVoid(Effect.forkDetach(onDeployed));
      yield* onDeployed;
      return yield* Effect.never;
    });
    return HttpClient.transform(own, (response, request) => {
      const reads = request.method === "GET" || request.method === "HEAD";
      return Effect.tap(reads ? response : heldWhileWriting(response), (answer) => {
        if (answer.status === 401) return startAgain;
        return reads || answer.status >= 400 ? Effect.void : typingSent(request.body);
      });
    });
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

import { Effect, Layer, type Schema } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { viewerChangedHeader, viewerHeader } from "./viewer.ts";

export const inProcessOrigin = "http://executor.internal";

const addressHost = HttpClient.mapRequest((request) =>
  request.url.startsWith("/") ? HttpClientRequest.prependUrl(request, inProcessOrigin) : request,
);

export const dashboardHttpClient: Layer.Layer<HttpClient.HttpClient> = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    typeof window === "undefined" ? addressHost(client) : client,
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

export const requestKey = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(requestKey).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${requestKey(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
};

export const hydrated = <R extends object>(
  request: R,
): R & { readonly serializationKey: string; readonly skipInitialRun: true } => ({
  ...request,
  serializationKey: requestKey(request),
  skipInitialRun: true,
});

export const hydratedResult =
  (options: {
    readonly key: string;
    readonly success: Schema.Constraint;
    readonly error?: Schema.Constraint;
  }) =>
  <R extends Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>>(atom: R): R =>
    Atom.serializable(atom, {
      key: options.key,
      schema: AsyncResult.Schema({
        success: options.success,
        ...(options.error === undefined ? {} : { error: options.error }),
      }) as unknown as Schema.Codec<Atom.Type<R>, unknown>,
      skipInitialRun: true,
    });

const notLoaded = AsyncResult.initial();

export const browserOnly = <A, E>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
): Atom.Atom<AsyncResult.AsyncResult<A, E>> =>
  typeof window === "undefined"
    ? Atom.make<AsyncResult.AsyncResult<A, E>>(notLoaded)
    : Atom.withServerValue(atom, () => notLoaded);

const documentViewers = new WeakMap<
  Document,
  { readonly userId: string; readonly reload: () => void }
>();

export const bindDashboardViewer = (userId: string, reload: () => void) => {
  if (typeof document !== "undefined" && !documentViewers.has(document))
    documentViewers.set(document, { userId, reload });
};

export const dashboardFetch: typeof globalThis.fetch = async (input, init) => {
  const viewer = typeof document === "undefined" ? undefined : documentViewers.get(document);
  if (viewer === undefined) return globalThis.fetch(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  if (
    url.origin !== window.location.origin ||
    (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/dashboard/api/")) ||
    url.pathname === "/api/auth/get-session"
  )
    return globalThis.fetch(input, init);

  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.set(viewerHeader, viewer.userId);
  const response = await globalThis.fetch(input, { ...init, headers, mode: "same-origin" });
  if (response.headers.has(viewerChangedHeader)) viewer.reload();
  return response;
};

export const dashboardAuthClientOptions =
  typeof window === "undefined"
    ? { baseURL: `${inProcessOrigin}/api/auth` }
    : { fetchOptions: { customFetchImpl: dashboardFetch } };

// ---------------------------------------------------------------------------
// The one redirect policy for requests that carry a stored credential.
//
// Integrations put credentials in headers of any name, in query parameters and
// in bodies, which `fetch` treats as ordinary parts of a request. So redirects
// are handled here instead:
//
//  - Within the request's origin, or to the https form of the same host, a
//    redirect is followed with everything it had.
//  - To another origin, the request either fails (`"refuse"`) or, by default,
//    continues as a plain GET that carries only headers on a fixed list
//    (`"without-credentials"`). The second is what downloads need: APIs answer
//    with a redirect to a pre-signed storage URL that needs no credential. A
//    request that needs its body there is refused in both modes, as is a target
//    URL that holds a credential.
// ---------------------------------------------------------------------------

import { Context, Data, Effect, Encoding, Layer, Option, Predicate, Schema } from "effect";
import {
  FetchHttpClient,
  Headers as HttpHeaders,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/unstable/http";

export type CrossOriginRedirects = "refuse" | "without-credentials";

/** What the policy does with a redirect to another origin. A reference, not an
 *  argument, so a caller can tighten a client it was handed. */
export const CrossOriginRedirectMode = Context.Reference<CrossOriginRedirects>(
  "@executor-js/sdk/CrossOriginRedirectMode",
  { defaultValue: () => "without-credentials" },
);

/** The credential values of the connection a request is made for. A redirect to
 *  another origin whose URL contains one is refused. Core sets this around
 *  every plugin call; other configuration, such as an API version, is not a
 *  credential and does not belong here. */
export const RedirectSecrets = Context.Reference<ReadonlyArray<string>>(
  "@executor-js/sdk/RedirectSecrets",
  { defaultValue: () => [] },
);

/** A redirect to another origin that was not followed. The message names the
 *  target without its userinfo, query or fragment. */
export class RedirectRefused extends Data.TaggedError("RedirectRefused")<{
  readonly message: string;
  readonly location?: string;
}> {}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;

/** The headers a request keeps at another origin. A credential header can have
 *  any other name. */
const CROSS_ORIGIN_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "range",
  "user-agent",
]);

const isHttpsUpgrade = (from: URL, to: URL): boolean =>
  from.hostname === to.hostname &&
  from.protocol === "http:" &&
  from.port === "" &&
  to.protocol === "https:" &&
  to.port === "";

/** Same scheme, host and port, or the https form of the same host with both on
 *  default ports. */
export const isWithinOrigin = (from: URL, to: URL): boolean =>
  from.origin === to.origin || isHttpsUpgrade(from, to);

/** Whether a redirect only corrects the address of the same endpoint: its
 *  scheme or its trailing slash. */
const isSameEndpoint = (from: URL, to: URL): boolean =>
  from.pathname.replace(/\/+$/, "") === to.pathname.replace(/\/+$/, "");

const PERCENT_ENCODED = /(?:%[0-9a-f]{2})+/gi;
const MAX_DECODINGS = 3;

const percentDecoded = (text: string): string =>
  text.replace(PERCENT_ENCODED, (run) =>
    new TextDecoder().decode(
      Uint8Array.from(run.slice(1).split("%"), (byte) => Number.parseInt(byte, 16)),
    ),
  );

/** The text as written, and as it reads once decoded. */
const readings = (text: string): ReadonlyArray<string> => {
  const found = new Set([text]);
  let latest: ReadonlyArray<string> = [text];
  for (let decoded = 0; decoded < MAX_DECODINGS && latest.length > 0; decoded += 1) {
    latest = [
      ...new Set(
        latest.flatMap((each) => [percentDecoded(each), percentDecoded(each.replaceAll("+", " "))]),
      ),
    ].filter((each) => !found.has(each));
    for (const each of latest) found.add(each);
  }
  return [...found];
};

const writings = (value: string): ReadonlyArray<string> => {
  const base64 = Encoding.encodeBase64(value).replace(/=+$/, "");
  return [value, base64, base64.replaceAll("+", "-").replaceAll("/", "_")];
};

/** Whether text contains one of the values, plain or encoded. */
export const containsValue = (text: string, values: ReadonlyArray<string>): boolean => {
  const present = values.map((value) => value.trim()).filter((value) => value !== "");
  if (present.length === 0) return false;
  const found = readings(text);
  return present.some((value) =>
    writings(value).some((written) => found.some((reading) => reading.includes(written))),
  );
};

/** The target as an error may show it: without userinfo, query or fragment, and
 *  without any part that holds a value the request carried. */
const shown = (target: URL, sensitive: ReadonlyArray<string>): string | undefined =>
  containsValue(target.origin, sensitive)
    ? undefined
    : containsValue(target.pathname, sensitive)
      ? target.origin
      : `${target.origin}${target.pathname}`;

const refused = (target: URL, why: string, sensitive: ReadonlyArray<string>): RedirectRefused => {
  const location = shown(target, sensitive);
  const address =
    location === undefined ? "a different address" : `a different address, ${location}`;
  return new RedirectRefused({
    ...(location === undefined ? {} : { location }),
    message: `The server redirected this request to ${address}. Executor did not follow it, because ${why}. If you trust that address, use it as the URL in the integration's settings.`,
  });
};

export interface RedirectedRequest {
  readonly url: URL;
  readonly method: string;
  /** Where the first request went. The credential belongs there only. */
  readonly home: URL;
  /** The connection's credential values. */
  readonly secrets?: ReadonlyArray<string>;
  /** Everything the request carried that an error leaves out. */
  readonly sensitive?: ReadonlyArray<string>;
}

export type RedirectStep =
  /** Not a redirect to act on: the response is the answer. */
  | { readonly kind: "answer" }
  | { readonly kind: "refuse"; readonly error: RedirectRefused }
  | {
      readonly kind: "follow";
      readonly url: URL;
      readonly method: string;
      readonly keepBody: boolean;
      readonly keepHeader: (name: string, value: string) => boolean;
    };

const ANSWER: RedirectStep = { kind: "answer" };

/** What to do with one response. */
export const redirectStep = (
  request: RedirectedRequest,
  response: { readonly status: number; readonly location: string | null | undefined },
  mode: CrossOriginRedirects,
): RedirectStep => {
  if (!REDIRECT_STATUSES.has(response.status) || response.location == null) return ANSWER;
  if (!URL.canParse(response.location, request.url.href)) return ANSWER;
  const target = new URL(response.location, request.url);
  if (target.protocol !== "http:" && target.protocol !== "https:") return ANSWER;
  // A fetch would send userinfo as a Basic credential. Nobody configured one.
  target.username = "";
  target.password = "";
  const secrets = request.secrets ?? [];
  const sensitive = [...secrets, ...(request.sensitive ?? [])];

  const reads = request.method === "GET" || request.method === "HEAD";
  const within = isWithinOrigin(request.url, target);
  if (
    mode === "without-credentials" &&
    !isWithinOrigin(request.home, target) &&
    containsValue(response.location, secrets)
  ) {
    return {
      kind: "refuse",
      error: refused(target, "the new address contains a credential", sensitive),
    };
  }
  const keepsMethod =
    reads ||
    response.status === 307 ||
    response.status === 308 ||
    (response.status !== 303 && within && isSameEndpoint(request.url, target));

  if (within) {
    if (keepsMethod) {
      return {
        kind: "follow",
        url: target,
        method: request.method,
        keepBody: true,
        keepHeader: () => true,
      };
    }
    // As fetch does: the redirect points at a page about the result.
    return {
      kind: "follow",
      url: target,
      method: "GET",
      keepBody: false,
      keepHeader: (name) => !name.startsWith("content-"),
    };
  }

  if (mode === "refuse") {
    return { kind: "refuse", error: refused(target, "the request carries credentials", sensitive) };
  }
  if (keepsMethod && !reads) {
    return {
      kind: "refuse",
      error: refused(target, "that would send the request's contents there", sensitive),
    };
  }
  return {
    kind: "follow",
    url: target,
    method: request.method === "HEAD" ? "HEAD" : "GET",
    keepBody: false,
    keepHeader: (name, value) => CROSS_ORIGIN_HEADERS.has(name) && !containsValue(value, secrets),
  };
};

/** The values a request carried in its query and in any header that can hold a
 *  credential. */
const carried = (url: URL, headers: Iterable<readonly [string, string]>): ReadonlyArray<string> => [
  ...url.searchParams.values(),
  ...[...headers]
    .filter(([name]) => !CROSS_ORIGIN_HEADERS.has(name) && !name.startsWith("content-"))
    .flatMap(([, value]) => [value, ...value.split(/\s+/)]),
];

const decodeJsonFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const bodyValues = (body: unknown): ReadonlyArray<string> => {
  if (body instanceof URLSearchParams) return [...body.values()];
  if (typeof body !== "string") return [];
  return Option.match(decodeJsonFields(body), {
    onNone: () => [...new URLSearchParams(body).values()],
    onSome: (fields) => Object.values(fields).filter(Predicate.isString),
  });
};

const requestUrl = (request: HttpClientRequest.HttpClientRequest): URL | undefined =>
  Option.getOrUndefined(HttpClientRequest.toUrl(request));

/** Applies the policy to a client. Safe to apply more than once. */
export const withRedirectPolicy = <E, R>(
  client: HttpClient.HttpClient.With<E, R>,
): HttpClient.HttpClient.With<E | HttpClientError.HttpClientError, R> => {
  const send = (
    request: HttpClientRequest.HttpClientRequest,
    followed: number,
    home?: URL,
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, E | HttpClientError.HttpClientError, R> =>
    Effect.gen(function* () {
      const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
      const response = yield* client.postprocess(Effect.succeed(request)).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          ...Option.getOrElse(init, () => ({})),
          redirect: "manual",
        }),
      );
      const url = requestUrl(request);
      if (url === undefined || followed >= MAX_REDIRECTS) return response;
      const step = redirectStep(
        {
          url,
          method: request.method,
          home: home ?? url,
          secrets: yield* RedirectSecrets,
          sensitive: carried(url, Object.entries(request.headers)),
        },
        { status: response.status, location: response.headers["location"] },
        yield* CrossOriginRedirectMode,
      );
      if (step.kind === "answer") return response;
      if (step.kind === "refuse") {
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause: step.error,
            description: step.error.message,
          }),
        });
      }
      const headers = HttpHeaders.fromInput(
        Object.entries(request.headers).filter(([name, value]) => step.keepHeader(name, value)),
      );
      const next = HttpClientRequest.make(step.method as "GET")(step.url, { headers });
      return yield* send(
        step.keepBody ? HttpClientRequest.setBody(next, request.body) : next,
        followed + 1,
        home ?? url,
      );
    });
  return HttpClient.makeWith(
    (request) => Effect.flatMap(request, (prepared) => send(prepared, 0)),
    client.preprocess as HttpClient.HttpClient.Preprocess<E, R>,
  );
};

/** A client that fails a redirect to another origin instead of continuing
 *  without credentials. For requests no other origin can answer: MCP, GraphQL
 *  and client registration. */
export const refusingCrossOriginRedirects = <E, R>(
  client: HttpClient.HttpClient.With<E, R>,
): HttpClient.HttpClient.With<E | HttpClientError.HttpClientError, R> =>
  HttpClient.transformResponse(
    withRedirectPolicy(client),
    Effect.provideService(CrossOriginRedirectMode, "refuse" as const),
  );

export const redirectPolicyLayer = (
  layer: Layer.Layer<HttpClient.HttpClient>,
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(Effect.service(HttpClient.HttpClient), withRedirectPolicy),
  ).pipe(Layer.provide(layer));

/** The policy for code that needs a `fetch`, always refusing another origin:
 *  token endpoints and MCP transports, whose bodies hold credentials. */
export const fetchRefusingCrossOriginRedirects = (
  underlying?: typeof globalThis.fetch,
): typeof globalThis.fetch =>
  (async (input: Parameters<typeof globalThis.fetch>[0] | URL, init?: RequestInit) => {
    // Read late, so a replaced global is honored.
    // oxlint-disable-next-line executor/no-raw-fetch -- boundary: exposes a guarded Fetch API adapter for libraries that require fetch
    const send = underlying ?? globalThis.fetch;
    const home = new URL(input instanceof Request ? input.url : String(input));
    let url = home;
    let current: Parameters<typeof globalThis.fetch>[0] | URL = input;
    let next: RequestInit = { ...init, redirect: "manual" };
    for (let followed = 0; ; followed += 1) {
      const response = await send(current, next);
      if (followed >= MAX_REDIRECTS) return response;
      const method = next.method ?? (current instanceof Request ? current.method : "GET");
      const step = redirectStep(
        {
          url,
          method: method.toUpperCase(),
          home,
          sensitive: [
            ...carried(url, new Headers(next.headers).entries()),
            ...bodyValues(next.body),
          ],
        },
        { status: response.status, location: response.headers.get("location") },
        "refuse",
      );
      // A stream or a Request body is spent and cannot be sent again.
      const spent = current instanceof Request || next.body instanceof ReadableStream;
      if (step.kind === "answer" || (step.kind === "follow" && step.keepBody && spent)) {
        return response;
      }
      await response.body?.cancel();
      // oxlint-disable-next-line executor/no-try-catch-or-throw -- boundary: Fetch-compatible adapter can only signal through a rejected promise
      if (step.kind === "refuse") throw step.error;
      const headers = new Headers(next.headers);
      for (const [name, value] of [...headers]) {
        if (!step.keepHeader(name, value)) headers.delete(name);
      }
      url = step.url;
      current = step.url;
      next = { ...next, method: step.method, headers, body: step.keepBody ? next.body : undefined };
    }
  }) as typeof globalThis.fetch;

/** The refusal behind a failure, however deeply a client or SDK wrapped it. */
export const redirectRefusalFrom = (cause: unknown): RedirectRefused | undefined => {
  let current: unknown = cause;
  for (let depth = 0; depth < 8; depth += 1) {
    if (Predicate.isTagged(current, "RedirectRefused")) return current as RedirectRefused;
    if (!Predicate.isObject(current)) return undefined;
    const link = current as {
      readonly reason?: unknown;
      readonly cause?: unknown;
      readonly data?: { readonly cause?: unknown };
    };
    // The MCP SDK keeps the original failure under `data.cause`.
    current = Predicate.isObject(link.reason) ? link.reason : (link.cause ?? link.data?.cause);
  }
  return undefined;
};

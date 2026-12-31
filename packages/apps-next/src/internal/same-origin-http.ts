import { Effect, Option, Predicate } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import type * as Accounts from "../Accounts.ts";
import * as Provider from "../Provider.ts";
import { canParseUrl } from "./url.ts";

export type PartHttp =
  | HttpClient.HttpClient
  | HttpClient.HttpClient.With<HttpClientError.HttpClientError | Accounts.AccountError>;

export type FailureKind =
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "unavailable"
  | "rejected"
  | "failed";

const followedStatuses = new Set([301, 302, 307, 308]);

const maxRedirects = 3;

export const isAccountError = (value: unknown): value is Accounts.AccountError =>
  Predicate.isTagged(value, "NotLinked") ||
  Predicate.isTagged(value, "NeedsReconnection") ||
  Predicate.isTagged(value, "AccountUnavailable");

export const failureKind = (error: unknown): FailureKind => {
  if (HttpClientError.isHttpClientError(error)) {
    const response = error.response;
    return response === undefined ? "unavailable" : (Provider.statusKind(response) ?? "failed");
  }
  return Predicate.isTagged(error, "AccountUnavailable") ? "unavailable" : "failed";
};

/**
 * The author's client, sent with `redirect: "manual"`: a 301, 302, 307 or 308
 * to the request's own origin, when that is one of `origins`, is followed by
 * hand, keeping method and body, up to three times; one to another origin is
 * returned unfollowed and named in the app's log. An
 * account error the author's client raises is kept and surfaced by `surfaced`
 * in place of the transport failure that carried it.
 */
export const sameOrigin = (
  author: PartHttp,
  origins: string | ReadonlyArray<string>,
  label: string,
  part: string,
) =>
  Effect.gen(function* () {
    const followed: ReadonlyArray<string> = typeof origins === "string" ? [origins] : origins;
    const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
    const manual = { ...Option.getOrElse(init, () => ({})), redirect: "manual" as const };
    const held: { error?: Accounts.AccountError } = {};
    const sent = author as HttpClient.HttpClient.With<
      HttpClientError.HttpClientError | Accounts.AccountError
    >;
    const sendOnce = (request: HttpClientRequest.HttpClientRequest) =>
      sent.execute(request).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, manual),
        Effect.catchIf(isAccountError, (error) => {
          held.error = error;
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: error,
                description: error.message,
              }),
            }),
          );
        }),
      );
    const following = (
      request: HttpClientRequest.HttpClientRequest,
      hops: number,
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError> =>
      Effect.flatMap(sendOnce(request), (response) => {
        const location = response.headers["location"];
        if (!followedStatuses.has(response.status) || location === undefined)
          return Effect.succeed(response);
        if (!canParseUrl(location, request.url))
          return Effect.as(
            Effect.logWarning(
              `${part}: the server under ${label} redirected to an address that is not a URL, which is not followed`,
            ),
            response,
          );
        const target = new URL(location, request.url);
        if (target.origin !== new URL(request.url).origin || !followed.includes(target.origin))
          return Effect.as(
            Effect.logWarning(
              `${part}: the server under ${label} redirected to another origin, ${target.origin}, which is not followed`,
            ),
            response,
          );
        if (hops >= maxRedirects)
          return Effect.as(
            Effect.logWarning(
              `${part}: the server under ${label} redirected more than ${maxRedirects} times, which are not followed`,
            ),
            response,
          );
        return following(HttpClientRequest.setUrl(request, target.toString()), hops + 1);
      });
    const http: HttpClient.HttpClient = HttpClient.makeWith<
      never,
      never,
      HttpClientError.HttpClientError,
      never
    >((prepared) => Effect.flatMap(prepared, (request) => following(request, 0)), Effect.succeed);
    const surfaced = <A, E, Q>(
      effect: Effect.Effect<A, E, Q>,
    ): Effect.Effect<A, E | Accounts.AccountError, Q> =>
      Effect.catch(effect, (error): Effect.Effect<never, E | Accounts.AccountError> =>
        held.error === undefined ? Effect.fail(error) : Effect.fail(held.error),
      );
    return { http, surfaced };
  });

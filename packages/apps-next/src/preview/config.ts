import { Effect, type Layer } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type { KeyValueStore } from "effect/persistence";
import type { SqlClient } from "effect/sql";
import type { TestCredential } from "../internal/stand-in-host.ts";

export type { TestCredential } from "../internal/stand-in-host.ts";

/** What a preview's `seed` may use: the app's database, its key-value store and its HTTP client. */
export type PreviewServices =
  | SqlClient.SqlClient
  | KeyValueStore.KeyValueStore
  | HttpClient.HttpClient;

/**
 * An app's `preview.ts`: the demo it runs as on its listing, in the visitor's own browser, with no
 * Executor and no network.
 */
export interface PreviewConfig<E = unknown, R = PreviewServices> {
  /** Who the page is signed in as. */
  readonly session: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly role?: "admin" | "member" | undefined;
  };
  /** Settings and secrets, as `Config` reads them. */
  readonly settings?: Readonly<Record<string, string>> | undefined;
  /**
   * Linked accounts, as `apps/testing` takes them: `"<account>"` for an `app` account,
   * `"<account>:<userId>"` for a member's. Each value is the token, or the credential.
   */
  readonly tokens?: Readonly<Record<string, string | TestCredential>> | undefined;
  /**
   * The HTTP client the app and every linked account's `http` use. Pass a function to create a
   * fresh client on every boot and reset. Default: {@link offline}, which refuses every request.
   * Build one with {@link respond}.
   */
  readonly http?: HttpClient.HttpClient | (() => HttpClient.HttpClient) | undefined;
  /** Where the clock starts, in epoch milliseconds or as a `Date`. It then runs in real time. */
  readonly now?: number | Date | undefined;
  /** More services for the app and the seed, built on the preview's own. */
  readonly layer?: Layer.Layer<never, unknown, unknown> | undefined;
  /** Demo data, written after migrations and app registration, before requests are served. */
  readonly seed?: Effect.Effect<void, E, R> | undefined;
}

/** Declare an app's preview: `export default Preview.define({ ... })` in `preview.ts`. */
export const define = <E = never, R = PreviewServices>(
  config: PreviewConfig<E, R>,
): PreviewConfig<E, R> => config;

const refused = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      description: `This preview runs offline and does not answer ${request.method} ${request.url}. Answer it with Preview.respond in preview.ts.`,
    }),
  });

/** The default `http`: every request fails with an `HttpClientError`, and nothing leaves the page. */
export const offline: HttpClient.HttpClient = HttpClient.make((request) =>
  Effect.fail(refused(request)),
);

const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
  request.method === "GET" || request.method === "HEAD"
    ? undefined
    : request.body._tag === "Uint8Array"
      ? (request.body.body as BodyInit)
      : request.body._tag === "Raw"
        ? (request.body.body as BodyInit)
        : undefined;

/**
 * An `http` that answers from `answer`. A request it returns `undefined` for fails as
 * {@link offline} does, so the preview never reaches the network.
 */
export const respond = (
  answer: (request: Request) => Response | undefined | Promise<Response | undefined>,
): HttpClient.HttpClient =>
  HttpClient.make((request, url) =>
    Effect.flatMap(
      Effect.promise(async () =>
        answer(
          new Request(url.href, {
            method: request.method,
            headers: request.headers as unknown as HeadersInit,
            body: bodyOf(request) ?? null,
          }),
        ),
      ),
      (response) =>
        response === undefined
          ? Effect.fail(refused(request))
          : Effect.succeed(HttpClientResponse.fromWeb(request, response)),
    ),
  );

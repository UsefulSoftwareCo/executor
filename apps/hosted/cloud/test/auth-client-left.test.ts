import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { RecordedMessage } from "@executor-js/utils/recorded-message";
import { requestBodyLimits } from "@executor-js/utils/request-body";
import { APIError } from "better-auth/api";
import { Cause, Effect, Exit, Schema, Tracer } from "effect";
import { HttpServerError, HttpServerRequest, HttpServerResponse } from "effect/http";
import { savedMessageWords } from "../src/contracts/recorded-auth-error.ts";
import { withAuthRequest } from "../src/implementation/auth-request.ts";
import { recordAuthError } from "../src/implementation/recorded-auth-error.ts";
import { startGateway } from "../testing/client-left/workerd.ts";
import { statusOfFailingAuth } from "../testing/failing-auth.ts";
import { productionFlags } from "../testing/production-workers.ts";
import declarations from "./auth-client-left.verifies.ts";

const setup = Effect.acquireRelease(
  Effect.flatMap(productionFlags("Api"), (flags) => Effect.promise(() => startGateway(flags))),
  (gateway) => Effect.promise(() => gateway.stop()),
);

const endings = {
  "client left": () => new DOMException("The client has disconnected", "AbortError"),
  "connection lost": () => new Error("Network connection lost."),
  "stream used": () => new TypeError("This ReadableStream is disturbed (has already been read)."),
  "memory limit": () => new Error("Worker exceeded memory limit."),
  "another connection lost": () => new Error("Lookup failed: Network connection lost."),
  "no error": () => undefined,
} as const;
const Ending = Schema.Literals([
  "client left",
  "connection lost",
  "stream used",
  "memory limit",
  "another connection lost",
  "no error",
]);

const traced = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const attributes = new Map<string, unknown>();
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const attribute = span.attribute.bind(span);
        span.attribute = (key, value) => {
          attributes.set(key, value);
          attribute(key, value);
        };
        return span;
      },
    });
    const exit = yield* effect.pipe(
      Effect.withSpan("request", { kind: "server" }),
      Effect.withTracer(tracer),
      Effect.exit,
    );
    return { exit, attributes: Object.fromEntries(attributes) };
  });

const statusOf = (exit: Exit.Exit<HttpServerResponse.HttpServerResponse, unknown>) =>
  Exit.isSuccess(exit)
    ? Effect.succeed(exit.value.status)
    : Effect.map(HttpServerError.causeResponse(exit.cause), ([response]) => response.status);

tests(declarations, {
  "a-half-sent-request-goes-no-further": property(
    {},
    (_, { setup: gateway }) =>
      Effect.gen(function* () {
        const route = "/api/auth/oauth2/token";
        expect(yield* Effect.promise(() => gateway.send("lookup", false, route))).toEqual({
          status: 204,
          answer: "204",
          received: 1,
        });
        expect(yield* Effect.promise(() => gateway.send("lookup", true, route))).toEqual({
          status: 499,
          clientLeft: "sending",
          received: 0,
        });
      }),
    { setup, runs: 1 },
  ),
  "only-the-client-leaving-is-499": property(
    { ending: Ending, aborted: Schema.Boolean, sent: Schema.Literals([0, 1, 1000]) },
    ({ ending, aborted, sent }) =>
      Effect.gen(function* () {
        const client = new AbortController();
        const error = endings[ending]();
        let handled = 0;
        const request = new Request("https://example.test/api/auth/oauth2/token", {
          method: "POST",
          signal: client.signal,
          duplex: "half",
          body: new ReadableStream<Uint8Array>({
            start: (controller) => {
              if (sent > 0) controller.enqueue(new Uint8Array(sent));
            },
            pull: (controller) => {
              if (aborted) client.abort();
              controller.error(error);
            },
          }),
        } as RequestInit);
        const { exit, attributes } = yield* traced(
          withAuthRequest(() =>
            Effect.sync(() => {
              handled += 1;
              return HttpServerResponse.empty();
            }),
          ).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(request),
            ),
          ),
        );
        const left = ending === "client left" || ending === "connection lost";
        expect(handled).toBe(0);
        expect(yield* statusOf(exit)).toBe(left ? 499 : 500);
        expect(attributes["auth.client_left"]).toBe(left ? "sending" : undefined);
        if (left) return expect(attributes["auth.error.type"]).toBeUndefined();
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
          _tag: "AuthRequestUnread",
        });
        expect(attributes["auth.error.type"]).toBe(error === undefined ? "Unknown" : error.name);
      }),
    { runs: 60 },
  ),
  "a-large-request-is-still-refused": property(
    { over: Schema.Boolean, declared: Schema.Boolean },
    ({ over, declared }) =>
      Effect.gen(function* () {
        const limit = Number(requestBodyLimits.auth);
        const chunk = new Uint8Array(65_536);
        let pulled = 0;
        let handled = 0;
        const length = over ? limit * 20 : limit;
        const request = new Request("https://example.test/api/auth/oauth2/token", {
          method: "POST",
          duplex: "half",
          ...(declared ? { headers: { "content-length": String(length) } } : {}),
          body: new ReadableStream<Uint8Array>({
            pull: (controller) => {
              if (pulled >= length) return controller.close();
              pulled += chunk.length;
              controller.enqueue(chunk);
            },
          }),
        } as RequestInit);
        const { exit } = yield* traced(
          withAuthRequest((web) =>
            Effect.promise(async () => {
              handled = (await web.arrayBuffer()).byteLength;
              return HttpServerResponse.empty();
            }),
          ).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(request),
            ),
          ),
        );
        expect(yield* statusOf(exit)).toBe(over ? 413 : 204);
        expect(handled).toBe(over ? 0 : limit);
        expect(pulled).toBeLessThanOrEqual(limit + 4 * chunk.length);
      }),
    { runs: 8 },
  ),
  "a-failure-says-its-kind": property(
    {
      failure: Schema.Literals([
        "a thrown error",
        "an answered failure with a cause",
        "an answered failure",
        "a refusal",
      ]),
    },
    ({ failure }) =>
      Effect.gen(function* () {
        const { exit, attributes } = yield* traced(statusOfFailingAuth(failure, recordAuthError));
        expect(exit).toEqual(Exit.succeed(failure === "a refusal" ? 400 : 500));
        const kind = {
          "a thrown error": "TypeError",
          "an answered failure with a cause": "RangeError",
          "an answered failure": "APIError",
          "a refusal": undefined,
        }[failure];
        expect(attributes).toEqual(
          kind === undefined
            ? {}
            : { "auth.error.type": kind, "auth.error.message": "invalid token" },
        );
      }),
    { runs: 12 },
  ),
  "a-saved-error-holds-no-value": property(
    {
      before: Schema.Literals(["Invalid token", "duplicate key value", "Cannot read"]),
      value: Schema.String,
      joint: Schema.Literals([" ", ": ", "=", '"', "\n"]),
      field: Schema.Literals([
        "message",
        "name",
        "_tag",
        "recorded message",
        "cause",
        "thrown text",
        "thrown object",
      ]),
    },
    ({ before, value, joint, field }) =>
      Effect.gen(function* () {
        const text = `${before}${joint}${value}`;
        const error = Object.assign(new Error(field === "message" ? text : "Invalid token"), {
          ...(field === "name" || field === "_tag" ? { [field]: `Alice${value}` } : {}),
          ...(field === "recorded message" ? { [RecordedMessage]: text } : {}),
          ...(field === "cause" ? { cause: new Error(text) } : {}),
        });
        const thrown =
          field === "thrown text" ? text : field === "thrown object" ? { message: text } : error;
        const { attributes } = yield* traced(recordAuthError(thrown));
        const saved = String(attributes["auth.error.message"]);
        for (const word of saved.split(" "))
          expect(word === "…" || savedMessageWords.has(word)).toBe(true);
        expect(saved.length).toBeLessThanOrEqual(200);
        const isError = thrown === error;
        if (field !== "message") expect(saved).toBe(isError ? "invalid token" : "…");
        expect(attributes["auth.error.type"]).toBe(
          isError && field !== "name" && field !== "_tag" ? "Error" : "Unknown",
        );
        expect(Object.keys(attributes).sort()).toEqual(["auth.error.message", "auth.error.type"]);
        const long = yield* traced(
          recordAuthError(new Error(`${"token ".repeat(33)}authentication ${value}`)),
        );
        expect(long.attributes["auth.error.message"]).toBe("token ".repeat(33).trim());
        const guarded = Object.defineProperty(new Error(text), "name", {
          get: () => {
            throw new Error(text);
          },
        });
        const odd = yield* traced(recordAuthError(guarded));
        expect(odd.attributes).toEqual({ "auth.error.type": "Unknown", "auth.error.message": "…" });
        const refused = yield* traced(recordAuthError(new APIError("BAD_REQUEST")));
        expect(refused.attributes).toEqual({});
        const failed = yield* traced(recordAuthError(new APIError("INTERNAL_SERVER_ERROR")));
        expect(failed.attributes["auth.error.type"]).toBe("APIError");
      }),
    { runs: 100 },
  ),
});

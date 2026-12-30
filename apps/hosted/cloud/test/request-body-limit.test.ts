import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { SessionAuthentication } from "@executor-js/hosted-server/auth";
import { singleResourceOrigin } from "@executor-js/mcp-auth";
import { NamedOrganizationsList } from "@executor-js/sdk/core";
import { ByteSize, Cause, Deferred, Effect, Exit, Fiber, Option, Schema } from "effect";
import { HttpServerError, HttpServerRequest, HttpServerResponse } from "effect/http";
import { requestBodyLimits } from "../src/contracts/request-body-limits.ts";
import { readMcpRequestBody } from "../src/implementation/mcp-forward.ts";
import { readTextWithin } from "../src/implementation/request-body.ts";
import { authDecision, forwardWhenNamed } from "../src/infrastructure/accounts-forward.ts";
import { TwinRouting } from "../src/infrastructure/organization-route.ts";
import declarations from "./request-body-limit.verifies.ts";

const mebibyte = 1024 * 1024;
const sentSizes = Schema.Literals([2, 16, 48]);
const chunkBytes = 64 * 1024;
const mostReadOf = (limit: ByteSize.ByteSize) => Number(limit) + 3 * chunkBytes;
const origin = "https://cloud.example.com";
const mcpPrefix = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"execute","arguments":{"code":"`;
const membershipPaths = Schema.Literals([
  "/api/auth/organization/leave",
  "/api/auth/organization/remove-member",
]);

const largeRequest = (
  path: string,
  sentBytes: number,
  headers: Record<string, string>,
  prefix: string,
) => {
  const pulled = { bytes: 0 };
  const encoder = new TextEncoder();
  const head = encoder.encode(prefix);
  const filler = encoder.encode("a".repeat(chunkBytes));
  const tail = encoder.encode(`"}`);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk =
        pulled.bytes === 0
          ? head
          : pulled.bytes + filler.length + tail.length >= sentBytes
            ? tail
            : filler;
      pulled.bytes += chunk.length;
      controller.enqueue(chunk);
      if (chunk === tail) controller.close();
    },
  });
  const init: RequestInit & { readonly duplex: "half" } = {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    duplex: "half",
  };
  return { request: HttpServerRequest.fromWeb(new Request(`${origin}${path}`, init)), pulled };
};

const notReached = () => Effect.die("this test does not reach this");

const noSession = SessionAuthentication.of({
  origin,
  resourceOrigins: singleResourceOrigin(origin),
  current: () => Effect.succeed(null),
  organization: notReached,
  organizationSlug: notReached,
  membership: notReached,
  removeOrganization: notReached,
  removeUser: notReached,
});

const failureTag = <A, E extends { readonly _tag: string }>(exit: Exit.Exit<A, E>) =>
  Exit.isSuccess(exit)
    ? "succeeded"
    : Option.match(Cause.findErrorOption(exit.cause), {
        onNone: () => "died",
        onSome: (error) => error._tag,
      });

const parseRefusal = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return `decided ${exit.value}`;
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  return HttpServerError.isHttpServerError(error) && error.reason._tag === "RequestParseError"
    ? error.reason.reason
    : "failed otherwise";
};

const handlerAnswer = Effect.succeed(HttpServerResponse.text("answered by the handler"));

const chunkedBody = (size: number, chunk: number) => {
  const sent = { bytes: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const next = Math.min(chunk, size - sent.bytes);
        sent.bytes += next;
        if (next > 0) controller.enqueue(new Uint8Array(next).fill(97));
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, sent };
};

const posted = (body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) => {
  const init: RequestInit & { readonly duplex: "half" } = {
    method: "POST",
    headers,
    body,
    duplex: "half",
  };
  return HttpServerRequest.fromWeb(new Request(`${origin}/api/large`, init));
};

tests(declarations, {
  "mcp-gateway-stops-reading-at-the-limit": property(
    { path: Schema.Literals(["/mcp", "/org/lab/mcp"]), sent: Schema.Literals([65, 96]) },
    ({ path, sent }) =>
      Effect.gen(function* () {
        const { request, pulled } = largeRequest(
          path,
          sent * mebibyte,
          { authorization: "Bearer token", accept: "application/json, text/event-stream" },
          mcpPrefix,
        );
        const read = yield* Effect.exit(
          readMcpRequestBody.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          ),
        );
        expect(failureTag(read)).toBe("McpRequestTooLarge");
        expect(pulled.bytes).toBeLessThanOrEqual(mostReadOf(requestBodyLimits.toolInput));
      }),
    { runs: 2, maxShrinks: 1 },
  ),
  "large-body-read-ends-at-its-limit": property(
    {
      limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200_000 })),
      past: Schema.Literals([-1, 0, 1]),
      chunk: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 70_000 })),
      declares: Schema.Boolean,
    },
    ({ limit, past, chunk, declares }) =>
      Effect.gen(function* () {
        const size = limit + past;
        const source = chunkedBody(size, Math.max(chunk, Math.ceil(size / 500)));
        const read = yield* Effect.exit(
          readTextWithin(ByteSize.bytes(limit)).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              posted(source.body, declares ? { "content-length": String(size) } : {}),
            ),
          ),
        );
        expect(Exit.isSuccess(read) ? read.value.length : parseRefusal(read)).toBe(
          past > 0 ? "BodyTooLarge" : size,
        );
        if (declares && past > 0) expect(source.sent.bytes).toBe(0);
      }),
  ),
  "slow-body-is-read-and-abandoned-with-its-caller": property(
    { size: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 5_000 })) },
    ({ size }) =>
      Effect.gen(function* () {
        const half = Math.floor(size / 2);
        const slow = new TransformStream<Uint8Array, Uint8Array>();
        const writer = slow.writable.getWriter();
        const arriving = yield* readTextWithin(ByteSize.bytes(size)).pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, posted(slow.readable)),
          Effect.forkChild,
        );
        yield* Effect.promise(() => writer.write(new Uint8Array(half).fill(97)));
        expect(arriving.pollUnsafe()).toBeUndefined();
        yield* Effect.promise(() => writer.write(new Uint8Array(size - half).fill(97)));
        yield* Effect.promise(() => writer.close());
        expect(yield* Fiber.join(arriving)).toHaveLength(size);
        const waiting = yield* Deferred.make<void>();
        const cancelled = yield* Deferred.make<void>();
        const stalled = new ReadableStream<Uint8Array>(
          {
            pull: () => {
              Deferred.doneUnsafe(waiting, Effect.void);
              return new Promise<void>(() => undefined);
            },
            cancel: () => {
              Deferred.doneUnsafe(cancelled, Effect.void);
            },
          },
          { highWaterMark: 0 },
        );
        const reading = yield* readTextWithin(ByteSize.bytes(size)).pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, posted(stalled)),
          Effect.forkChild,
        );
        yield* Deferred.await(waiting);
        yield* Fiber.interrupt(reading);
        expect(yield* Deferred.isDone(cancelled)).toBe(true);
      }),
    { runs: 5 },
  ),
  "membership-forward-stops-reading-at-the-limit": property(
    { path: membershipPaths, sent: sentSizes },
    ({ path, sent }) =>
      Effect.gen(function* () {
        const { request, pulled } = largeRequest(path, sent * mebibyte, {}, `{"organizationId":"`);
        const decided = yield* Effect.exit(
          authDecision(notReached)({ kind: "named", ids: ["named-organization"] }).pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
            Effect.provideService(SessionAuthentication, noSession),
          ),
        );
        expect(parseRefusal(decided)).toBe("BodyTooLarge");
        expect(pulled.bytes).toBeLessThanOrEqual(mostReadOf(requestBodyLimits.auth));
      }),
    { runs: 4, maxShrinks: 2 },
  ),
  "membership-forward-answers-too-large": property(
    { path: membershipPaths, sent: sentSizes },
    ({ path, sent }) =>
      Effect.gen(function* () {
        const { request, pulled } = largeRequest(path, sent * mebibyte, {}, `{"organizationId":"`);
        const answered = yield* forwardWhenNamed(authDecision(notReached))(handlerAnswer).pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request),
          Effect.provideService(SessionAuthentication, noSession),
          Effect.provideService(NamedOrganizationsList, {
            kind: "named",
            ids: ["named-organization"],
          }),
          Effect.provideService(TwinRouting, {
            role: "front",
            twins: { api: undefined, "app-pages": undefined },
          }),
        );
        expect(answered.status).toBe(413);
        const web = HttpServerResponse.toWeb(answered);
        expect(yield* Effect.promise(() => web.text())).toContain("larger than 1 MiB");
        expect(pulled.bytes).toBeLessThanOrEqual(mostReadOf(requestBodyLimits.auth));
      }),
    { runs: 4, maxShrinks: 2 },
  ),
});

import { fromCloudflareFetcher } from "alchemy/Cloudflare";
import { makeRequestEffect } from "alchemy/Cloudflare/Workers";
import { Effect, Exit, Option, Tracer } from "effect";
import { ExplainLostAnswer, withKeepAlive } from "@executor-js/mcp";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { openingWhileQuiet } from "../../../../../packages/mcp/src/implementation/keep-alive.ts";
import { withAuthRequest } from "../../src/implementation/auth-request.ts";
import {
  answerRestart,
  explainLostAnswer,
  forwardMcpRequest,
  readMcpRequestBody,
} from "../../src/implementation/mcp-forward.ts";
import {
  keepOpenWithoutSession,
  quietStreamsFor,
} from "../../src/implementation/mcp-quiet-stream.ts";
import { observeMcpStream } from "../../src/implementation/mcp-stream-observability.ts";

interface Environment {
  readonly SESSION_SERVER: Parameters<typeof fromCloudflareFetcher>[0];
  readonly SESSION: {
    idFromName(name: string): unknown;
    get(id: unknown): Parameters<typeof fromCloudflareFetcher>[0];
  };
}
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Handled {
  readonly status: number | undefined;
  readonly failure: string | undefined;
  readonly clientLeft: unknown;
}

const everyone = quietStreamsFor("*=100");
const handled: Array<Handled> = [];
const received: Array<string> = [];
const closed: Array<Readonly<Record<string, unknown>>> = [];
const recorded = new Set(["mcp.stream.close", "mcp.answer.lost"]);
const recording = (keep: (span: Tracer.NativeSpan) => void = () => {}) =>
  Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      keep(span);
      if (recorded.has(options.name))
        queueMicrotask(() =>
          closed.push({
            span: options.name,
            within: Option.getOrUndefined(
              Option.map(options.parent, (parent) =>
                parent._tag === "Span" ? parent.name : "a span from outside",
              ),
            ),
            ...Object.fromEntries(span.attributes),
          }),
        );
      return span;
    },
  });
const inactive =
  "Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request.";

export class Session {
  async fetch(request: Request) {
    const text = await request.text();
    received.push(text);
    if (text.includes("inactive"))
      return Effect.runPromise(
        makeRequestEffect(
          request as unknown as Parameters<typeof makeRequestEffect>[0],
          openingWhileQuiet(
            Effect.sleep("6 seconds").pipe(Effect.andThen(Effect.die(new Error(inactive)))),
            [7],
          ).pipe(
            Effect.flatMap(observeMcpStream("session")),
            Effect.withSpan("mcp.session.request"),
            Effect.provideService(ExplainLostAnswer, explainLostAnswer),
            Effect.orDie,
          ),
        ).pipe(Effect.scoped, Effect.withTracer(recording())) as Effect.Effect<Response>,
      );
    if (text.includes("reset")) throw new Error("Durable Object reset because it broke.");
    return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
  }
}

const answerAuth = withAuthRequest((request) =>
  Effect.promise(async () => {
    received.push(await request.text());
    return HttpServerResponse.empty();
  }),
).pipe(Effect.withSpan("auth.request", { kind: "server" }));

export default {
  async fetch(request: Request, environment: Environment, context: ExecutionContext) {
    if (new URL(request.url).pathname === "/handled")
      return Response.json({ handled, received, closed });
    const { pathname } = new URL(request.url);
    const served = pathname === "/served";
    const session = fromCloudflareFetcher(
      served
        ? environment.SESSION_SERVER
        : environment.SESSION.get(environment.SESSION.idFromName("session")),
    );
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = recording((span) => spans.push(span));
    const answered = Effect.runPromiseExit(
      makeRequestEffect(
        request as unknown as Parameters<typeof makeRequestEffect>[0],
        (pathname.startsWith("/api/auth/")
          ? answerAuth
          : Effect.gen(function* () {
              const body = yield* readMcpRequestBody;
              const received = yield* HttpServerRequest.HttpServerRequest;
              const traced = received.modify({
                headers: { ...received.headers, "x-traced": "yes" },
              });
              const forwarded = forwardMcpRequest(traced, body, session.fetch);
              return yield* (
                served || pathname === "/session"
                  ? forwarded.pipe(
                      Effect.map((response) =>
                        everyone(body.attributes["rpc.method"], undefined, undefined)
                          ? keepOpenWithoutSession(response)
                          : response,
                      ),
                      Effect.flatMap(observeMcpStream("gateway", body.attributes["rpc.method"])),
                      answerRestart(body.requests),
                      Effect.map(withKeepAlive),
                    )
                  : forwarded
              ).pipe(Effect.withSpan("mcp.session.forward"));
            })
        ).pipe(Effect.orDie),
      ).pipe(Effect.scoped, Effect.withTracer(tracer)) as Effect.Effect<Response>,
    );
    context.waitUntil(
      answered.then((exit) => {
        const span = spans.find(
          ({ name }) => name === "mcp.session.forward" || name === "auth.request",
        );
        const ended = span?.status._tag === "Ended" ? span.status.exit : undefined;
        handled.push({
          status: Exit.isSuccess(exit) ? exit.value.status : undefined,
          failure: ended !== undefined && Exit.isFailure(ended) ? String(ended.cause) : undefined,
          clientLeft:
            span?.attributes.get("executor.mcp.client_left") ??
            span?.attributes.get("auth.client_left"),
        });
      }),
    );
    const exit = await answered;
    if (Exit.isSuccess(exit)) return exit.value;
    throw exit.cause;
  },
};

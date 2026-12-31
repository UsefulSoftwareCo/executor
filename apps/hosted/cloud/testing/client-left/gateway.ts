import { fromCloudflareFetcher } from "alchemy/Cloudflare";
import { makeRequestEffect } from "alchemy/Cloudflare/Workers";
import { Effect, Exit, Tracer } from "effect";
import { HttpServerRequest } from "effect/http";
import {
  answerRestart,
  forwardMcpRequest,
  readMcpRequestBody,
} from "../../src/implementation/mcp-forward.ts";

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

const handled: Array<Handled> = [];
const received: Array<string> = [];

export class Session {
  async fetch(request: Request) {
    const text = await request.text();
    received.push(text);
    if (text.includes("reset")) throw new Error("Durable Object reset because it broke.");
    return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
  }
}

export default {
  async fetch(request: Request, environment: Environment, context: ExecutionContext) {
    if (new URL(request.url).pathname === "/handled") return Response.json({ handled, received });
    const session = fromCloudflareFetcher(
      new URL(request.url).pathname === "/served"
        ? environment.SESSION_SERVER
        : environment.SESSION.get(environment.SESSION.idFromName("session")),
    );
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const answered = Effect.runPromiseExit(
      makeRequestEffect(
        request as unknown as Parameters<typeof makeRequestEffect>[0],
        Effect.gen(function* () {
          const body = yield* readMcpRequestBody;
          const received = yield* HttpServerRequest.HttpServerRequest;
          const traced = received.modify({ headers: { ...received.headers, "x-traced": "yes" } });
          const forwarded = forwardMcpRequest(traced, body, session.fetch);
          return yield* (
            new URL(request.url).pathname === "/served"
              ? forwarded.pipe(answerRestart(body.requests))
              : forwarded
          ).pipe(Effect.withSpan("mcp.session.forward"));
        }).pipe(Effect.orDie),
      ).pipe(Effect.scoped, Effect.withTracer(tracer)) as Effect.Effect<Response>,
    );
    context.waitUntil(
      answered.then((exit) => {
        const span = spans.find(({ name }) => name === "mcp.session.forward");
        const ended = span?.status._tag === "Ended" ? span.status.exit : undefined;
        handled.push({
          status: Exit.isSuccess(exit) ? exit.value.status : undefined,
          failure: ended !== undefined && Exit.isFailure(ended) ? String(ended.cause) : undefined,
          clientLeft: span?.attributes.get("executor.mcp.client_left"),
        });
      }),
    );
    const exit = await answered;
    if (Exit.isSuccess(exit)) return exit.value;
    throw exit.cause;
  },
};

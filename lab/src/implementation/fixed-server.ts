import { createServer } from "node:http";
import type { Socket } from "node:net";
import { Effect, Ref } from "effect";
import { JourneyStepFailed } from "../contracts/journey.ts";
import type { HttpExchange } from "./http-recorder.ts";

export interface StandInExchange extends Omit<HttpExchange, "from"> {
  readonly from: string;
}

export interface FixedServer {
  readonly url: string;
  readonly requested: Effect.Effect<ReadonlyArray<string>>;
  readonly exchanges: Effect.Effect<ReadonlyArray<StandInExchange>>;
  readonly answer: (path: string, body: unknown) => Effect.Effect<void>;
}

const fixedAnswerTag: unique symbol = Symbol.for("@executor-js/lab/FixedAnswer");

export interface FixedAnswer {
  readonly [fixedAnswerTag]: true;
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export const fixedAnswer = (
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): FixedAnswer => ({
  [fixedAnswerTag]: true,
  status,
  body,
  headers,
});

const answersInTurnTag: unique symbol = Symbol.for("@executor-js/lab/AnswersInTurn");

export interface AnswersInTurn {
  readonly [answersInTurnTag]: true;
  readonly first: ReadonlyArray<unknown>;
  readonly last: unknown;
}

export const answersInTurn = (first: ReadonlyArray<unknown>, last: unknown): AnswersInTurn => ({
  [answersInTurnTag]: true,
  first,
  last,
});

const isAnswersInTurn = (value: unknown): value is AnswersInTurn =>
  typeof value === "object" && value !== null && answersInTurnTag in value;

const isFixedAnswer = (value: unknown): value is FixedAnswer =>
  typeof value === "object" && value !== null && fixedAnswerTag in value;

const requestBody = (contentType: string | undefined, text: string): unknown => {
  if (contentType?.startsWith("application/x-www-form-urlencoded") === true)
    return Object.fromEntries(new URLSearchParams(text));
  if (contentType?.startsWith("application/json") === true) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
};

export const startFixedServer = (
  routes: Readonly<Record<string, unknown>>,
  options: {
    readonly otherwise?: FixedAnswer;
    readonly name?: string;
    readonly recordBodies?: boolean;
    readonly methods?: ReadonlyArray<string>;
    readonly requiredHeaders?: Readonly<Record<string, string | undefined>>;
    readonly resetReusedConnections?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const served = new Map(Object.entries(routes));
    const exchanges = yield* Ref.make<ReadonlyArray<StandInExchange>>([]);
    const answered = new WeakSet<Socket>();
    const server = yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>, JourneyStepFailed>((resume) => {
        const opened = createServer((request, response) => {
          if (options.resetReusedConnections === true && answered.has(request.socket)) {
            Effect.runSync(
              Ref.update(exchanges, (all) => [
                ...all,
                {
                  from: options.name ?? "stand-in",
                  method: request.method ?? "GET",
                  path: new URL(request.url ?? "/", "http://fixed-server").pathname,
                  status: 0,
                },
              ]),
            );
            request.socket.resetAndDestroy();
            return;
          }
          answered.add(request.socket);
          const chunks: Array<Buffer> = [];
          const respond = () => {
            const path = new URL(request.url ?? "/", "http://fixed-server").pathname;
            const route = served.get(path);
            const [next, ...later] = isAnswersInTurn(route) ? route.first : [];
            const found = !isAnswersInTurn(route) ? route : next === undefined ? route.last : next;
            if (isAnswersInTurn(route)) served.set(path, answersInTurn(later, route.last));
            const allowed = options.methods?.includes(request.method ?? "GET") ?? true;
            const admitted = Object.entries(options.requiredHeaders ?? {}).every(
              ([name, value]) => request.headers[name.toLowerCase()] === value,
            );
            const answer = !admitted
              ? fixedAnswer(403, { error: "access denied" })
              : !allowed
                ? fixedAnswer(405, { error: "method not allowed" })
                : isFixedAnswer(found)
                  ? found
                  : found !== undefined
                    ? fixedAnswer(200, found)
                    : (options.otherwise ?? fixedAnswer(404, { error: "not found" }));
            const sent = Buffer.concat(chunks).toString("utf8");
            Effect.runSync(
              Ref.update(exchanges, (all) => [
                ...all,
                {
                  from: options.name ?? "stand-in",
                  method: request.method ?? "GET",
                  path,
                  status: answer.status,
                  ...(options.recordBodies === true && sent !== ""
                    ? { requestBody: requestBody(request.headers["content-type"], sent) }
                    : {}),
                  ...(options.recordBodies === true ? { response: answer.body } : {}),
                },
              ]),
            );
            response.writeHead(answer.status, {
              "content-type": "application/json",
              ...answer.headers,
            });
            response.end(JSON.stringify(answer.body));
          };
          if (options.recordBodies !== true) return respond();
          request.on("data", (chunk: Buffer) => chunks.push(chunk));
          request.on("end", respond);
        });
        opened.once("error", (error) =>
          resume(
            Effect.fail(
              new JourneyStepFailed({
                surface: "cli",
                step: "start a fixed-answer server",
                detail: error.message,
              }),
            ),
          ),
        );
        if (options.resetReusedConnections === true) opened.keepAliveTimeout = 0;
        opened.listen(0, "127.0.0.1", () => resume(Effect.succeed(opened)));
      }),
      (opened) =>
        Effect.callback<void>((resume) => {
          opened.closeAllConnections();
          opened.close(() => resume(Effect.void));
        }),
    );
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return {
      url: `http://127.0.0.1:${port}`,
      requested: Ref.get(exchanges).pipe(
        Effect.map((all) => all.map((exchange) => `${exchange.method} ${exchange.path}`)),
      ),
      exchanges: Ref.get(exchanges),
      answer: (path, body) =>
        Effect.sync(() => {
          served.set(path, body);
        }),
    } satisfies FixedServer;
  });

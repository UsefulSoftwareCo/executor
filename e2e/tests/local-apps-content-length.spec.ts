import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { connect } from "node:net";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Seen = Schema.Struct({ length: Schema.NullOr(Schema.String), bytes: Schema.Number });

const source = `import { Access } from "apps"
import { Effect, Layer, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

export const access = Access.declare({ public: ["/length", "/seen"] })

const seen: Array<{ readonly length: string | null; readonly bytes: number | null; readonly failed: string | null }> = []

export const app = Layer.mergeAll(
  HttpRouter.add("POST", "/length", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const length = request.headers["content-length"] ?? null
    const read = yield* request.stream.pipe(
      Stream.runFold(() => 0, (total, chunk) => total + chunk.length),
      Effect.result,
    )
    if (read._tag === "Failure") {
      seen.push({ length, bytes: null, failed: String(read.failure) })
      return HttpServerResponse.jsonUnsafe({ length, failed: true }, { status: 400 })
    }
    seen.push({ length, bytes: read.success, failed: null })
    return HttpServerResponse.jsonUnsafe({ length, bytes: read.success })
  })),
  HttpRouter.add("GET", "/seen", Effect.sync(() => HttpServerResponse.jsonUnsafe(seen))),
)
`;

const raw = (origin: string, app: string, head: string, payload: string, waitMs: number) =>
  Effect.callback<string, Error>((resume) => {
    const server = new URL(origin);
    const host = `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`;
    const socket = connect(Number(server.port), server.hostname);
    let answer = "";
    socket.on("data", (chunk) => {
      answer += chunk.toString("utf8");
    });
    const timer = setTimeout(() => socket.destroy(), waitMs);
    socket.on("close", () => {
      clearTimeout(timer);
      resume(Effect.succeed(answer));
    });
    socket.on("error", () => undefined);
    socket.write(
      `POST /length HTTP/1.1\r\nHost: ${host}\r\n${head}Connection: close\r\n\r\n${payload}`,
    );
  });

layer(TestLive, { excludeTestServices: true })("Local content length", (it) => {
  it.effect(scenarios.localAppsContentLength.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Content length",
            files: [
              {
                path: "package.json",
                content: JSON.stringify({
                  name: "content-length",
                  private: true,
                  type: "module",
                  dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                }),
              },
              { path: "index.ts", content: source },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const origin = target.metadata.origin;
        const whole = yield* raw(
          origin,
          app.id,
          "Content-Type: text/plain\r\nContent-Length: 11\r\n",
          "hello world",
          30_000,
        );
        const short = yield* raw(
          origin,
          app.id,
          "Content-Type: text/plain\r\nContent-Length: 100\r\n",
          "too short",
          5_000,
        );
        const seenAnswer = yield* Effect.callback<string, Error>((resume) => {
          const server = new URL(origin);
          const host = `${app.id.replace(/^app_/u, "app-")}.localhost:${server.port}`;
          const socket = connect(Number(server.port), server.hostname);
          let answer = "";
          socket.on("data", (chunk) => {
            answer += chunk.toString("utf8");
          });
          socket.on("close", () => resume(Effect.succeed(answer)));
          socket.on("error", () => undefined);
          socket.write(`GET /seen HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        });
        yield* evidence.json("seen.json", { seenAnswer });
        const Rows = Schema.Struct({
          calls: Schema.Array(
            Schema.Struct({
              name: Schema.NullOr(Schema.String),
              outcome: Schema.String,
              statusCode: Schema.NullOr(Schema.Number),
              startedAt: Schema.Unknown,
            }),
          ),
        });
        const rows = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?kind=request`, undefined, headers),
          (response) => body(Rows, response),
        );
        yield* evidence.json("content-length.json", { whole, short, rows });
        expect(whole.split("\r\n")[0]).toContain("200");
        const seen = Schema.decodeUnknownSync(Schema.fromJsonString(Seen))(
          whole
            .slice(whole.indexOf("\r\n\r\n") + 4)
            .replace(/^[0-9a-f]+\r\n/iu, "")
            .replace(/\r\n0\r\n\r\n$/u, ""),
        );
        expect(seen, "the app sees the caller's length and exactly that many bytes").toEqual({
          length: "11",
          bytes: 11,
        });
        expect(short, "a body shorter than its length is not answered").toBe("");
        const calls = rows.calls
          .filter((row) => row.name === "POST /length")
          .toSorted((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
        expect(calls.length, "both requests reached the app's address").toBe(2);
        expect(calls[0]?.statusCode, "the whole request is answered 200").toBe(200);
        expect(
          calls[1]?.statusCode,
          "the request cut short of its length is not answered as if its body were whole",
        ).not.toBe(200);
      }),
    ),
  );
});

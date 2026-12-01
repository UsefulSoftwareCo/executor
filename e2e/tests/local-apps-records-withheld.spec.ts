import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Call = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  outcome: Schema.String,
  statusCode: Schema.NullOr(Schema.Number),
  trace: Schema.NullOr(Schema.String),
  error: Schema.NullOr(
    Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
  ),
});
const Calls = Schema.Struct({ calls: Schema.Array(Call) });

const app = `import { Access } from "apps"
import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
export const access = Access.declare({ public: ["/who"] })
export const app = HttpRouter.add(
  "GET",
  "/who",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const authorization = request.headers["authorization"]
    const forged = request.headers["x-executor-call-authorization-withheld"]
    return authorization === undefined
      ? HttpServerResponse.text("no credential" + (forged === undefined ? "" : " forged"), { status: 401 })
      : HttpServerResponse.text("hello " + authorization.length + (forged === undefined ? "" : " forged"))
  }),
)
`;

const atAddress = (origin: string, appId: string, path: string, headers: Record<string, string>) =>
  Effect.callback<
    { readonly status: number; readonly headers: Record<string, unknown>; readonly text: string },
    Error
  >((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        headers: {
          host: `${appId.replace(/^app_/u, "app-")}.localhost:${server.port}`,
          ...headers,
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text: Buffer.concat(chunks).toString(),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end();
  });

layer(TestLive, { excludeTestServices: true })("Local records of a withheld credential", (it) => {
  it.effect(
    scenarios.localAppsRecordsAuthorizationWithheld.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const key = Redacted.value(target.apiKey);
          const headers = { authorization: `Bearer ${key}` };
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Who is calling",
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: "who-is-calling",
                    private: true,
                    type: "module",
                    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                  }),
                },
                { path: "index.ts", content: app },
              ],
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app: created } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${created.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const origin = target.metadata.origin;
          const withExecutorKey = yield* atAddress(origin, created.id, "/who?executor", {
            authorization: `Bearer ${key}`,
          });
          const withOwnToken = yield* atAddress(origin, created.id, "/who?own", {
            authorization: "Bearer the-app's-own-token",
          });
          const forged = yield* atAddress(origin, created.id, "/who?forged", {
            "x-executor-call-authorization-withheld": "1",
          });
          yield* evidence.json("answers.json", {
            withExecutorKey: { status: withExecutorKey.status, text: withExecutorKey.text },
            withOwnToken: { status: withOwnToken.status, text: withOwnToken.text },
            forged: { status: forged.status, text: forged.text },
          });
          expect(withExecutorKey.status, "the app saw no credential").toBe(401);
          expect(withExecutorKey.text, "and nothing the host added").toBe("no credential");
          expect(withExecutorKey.headers["x-executor-authorization-withheld"]).toBeDefined();
          expect(withOwnToken.status, "the app's own credential reaches it").toBe(200);
          expect(forged.status).toBe(401);
          expect(forged.text, "a client cannot forge the host's mark").toBe("no credential");

          const page = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${created.id}/records/calls?kind=request`,
              undefined,
              headers,
            ),
            (response) => body(Calls, response),
          ).pipe(
            Effect.flatMap((page) =>
              page.calls.length >= 3 ? Effect.succeed(page) : Effect.fail("rows not yet recorded"),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
          yield* evidence.json("rows.json", page.calls);
          const withheldRows = page.calls.filter(
            (call) => call.error?.tag === "AuthorizationWithheld",
          );
          expect(withheldRows, "only the call with an Executor credential says so").toHaveLength(1);
          expect(withheldRows[0]).toMatchObject({
            outcome: "ok",
            statusCode: 401,
            error: {
              message: expect.stringContaining(
                "held an Executor credential, so Executor did not pass it to the app",
              ),
            },
          });
          const everything = yield* session.send(
            "GET",
            `/api/apps/${created.id}/records/calls`,
            undefined,
            headers,
          );
          const traces = yield* Effect.forEach(
            page.calls.flatMap((call) => (call.trace === null ? [] : [call.trace])),
            (trace) =>
              Effect.map(
                session.send(
                  "GET",
                  `/api/apps/${created.id}/records/traces/${trace}?full=true`,
                  undefined,
                  headers,
                ),
                (response) => JSON.stringify(response.body),
              ),
          );
          const kept = JSON.stringify(everything.body) + traces.join("");
          expect(kept.includes(key), "the credential is kept nowhere in the records").toBe(false);
          expect(kept.includes(key.slice(-12)), "nor any part of it").toBe(false);
        }),
      ),
    300_000,
  );
});

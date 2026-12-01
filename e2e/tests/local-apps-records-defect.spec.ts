import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      statusCode: Schema.NullOr(Schema.Number),
      defect: Schema.NullOr(
        Schema.Struct({
          name: Schema.String,
          message: Schema.String,
          place: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
});

const defect = {
  name: "SqlError",
  message: "no such column: name",
  place: "src/items.ts:12:7",
};
const header = Buffer.from(JSON.stringify(defect)).toString("base64url");
const hostileHeader = Buffer.from(
  JSON.stringify({
    name: "N".repeat(300),
    message: "<script>alert(1)</script>" + "x".repeat(5_000),
    place: "<img src=x onerror=alert(1)>",
    outcome: "ok",
    callerUser: "someone-else",
  }),
).toString("base64url");
const routes = {
  "/broken": header,
  "/hostile": hostileHeader,
  "/garbage": "!!!not base64 at all {",
  "/huge": "A".repeat(9_000),
};

const brokenApp = `import { Access } from "apps"
import { Effect } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { Layer } from "effect"
const routes = ${JSON.stringify(routes)}
export const access = Access.declare({ public: [...Object.keys(routes), "/fine"] })
export const app = Layer.mergeAll(
  ...Object.entries(routes).map(([path, value]) =>
    HttpRouter.add(
      "GET",
      path,
      Effect.succeed(
        HttpServerResponse.text("Internal server error", {
          status: 500,
          headers: { "x-executor-app-defect": value },
        }),
      ),
    ),
  ),
  HttpRouter.add("GET", "/fine", Effect.succeed(HttpServerResponse.text("fine"))),
)
`;

const atAddress = (origin: string, app: string, path: string) =>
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
        headers: { host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}` },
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

layer(TestLive, { excludeTestServices: true })("Local records of a defect", (it) => {
  it.effect(
    scenarios.localAppsRecordsDefect.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Broken route",
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: "broken-route",
                    private: true,
                    type: "module",
                    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                  }),
                },
                { path: "index.ts", content: brokenApp },
              ],
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          for (const path of [...Object.keys(routes), "/fine"]) {
            const answer = yield* atAddress(target.metadata.origin, app.id, path);
            expect(answer.status, path).toBe(path === "/fine" ? 200 : 500);
            if (path !== "/fine")
              expect(answer.text, "the caller reads the generic words").toBe(
                "Internal server error",
              );
            expect(
              answer.headers["x-executor-app-defect"],
              `${path}: the header never reaches the caller`,
            ).toBeUndefined();
          }
          const rowOf = (path: string) =>
            Effect.flatMap(
              session.send(
                "GET",
                `/api/apps/${app.id}/records/calls?kind=request`,
                undefined,
                headers,
              ),
              (response) => body(Calls, response),
            ).pipe(
              Effect.flatMap((page) => {
                const found = page.calls.find((call) => call.name?.endsWith(` ${path}`));
                return found === undefined ? Effect.fail("no row yet") : Effect.succeed(found);
              }),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
            );
          const rows = {
            broken: yield* rowOf("/broken"),
            hostile: yield* rowOf("/hostile"),
            garbage: yield* rowOf("/garbage"),
            huge: yield* rowOf("/huge"),
            fine: yield* rowOf("/fine"),
          };
          yield* evidence.json("defect-rows.json", rows);
          expect(rows.broken).toMatchObject({ outcome: "error", statusCode: 500 });
          expect(rows.broken.defect, "a manager reads the defect itself").toEqual(defect);
          expect(
            rows.hostile,
            "a hostile header changes nothing but its own row's defect",
          ).toMatchObject({
            outcome: "error",
            statusCode: 500,
          });
          expect(rows.hostile.defect).toEqual({
            name: "N".repeat(200),
            message: ("<script>alert(1)</script>" + "x".repeat(5_000)).slice(0, 1_000),
            place: "<img src=x onerror=alert(1)>",
          });
          expect(rows.garbage.defect, "a header that does not decode is no defect").toBeNull();
          expect(rows.huge.defect, "a header over 8 KB is no defect").toBeNull();
          expect(rows.fine.defect, "another call of the same app is untouched").toBeNull();
        }),
      ),
    300_000,
  );
});

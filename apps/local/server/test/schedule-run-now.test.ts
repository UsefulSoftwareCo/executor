import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./schedule-run-now.verifies.ts";

const source = `import { appInterval, defineApp, mutation, object, router, userInterval } from "apps";
const tick = mutation({ input: object({}) }, async () => ({ ticked: true }));
export default defineApp({}, {
  tools: router({ tick }),
  schedules: {
    shared: appInterval({ minutes: 60 }, tick, {}),
    personal: userInterval({ minutes: 60 }, tick, {}),
  },
});`;

tests(declarations, {
  "runs-app-schedule-by-name": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const send = (request: Request.HttpClientRequest, status: number) =>
        Effect.gen(function* () {
          const response = yield* client.execute(request);
          expect(response.status, request.url).toBe(status);
          return yield* response.json;
        });
      const { version } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ version: Schema.String }),
      )(yield* send(Request.get("/api/framework/release"), 200));
      const { app } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }),
      )(
        yield* send(
          Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
            owner: "local",
            name: "Ticker",
            files: [
              { path: "index.ts", content: source },
              {
                path: "package.json",
                content: JSON.stringify({
                  name: "ticker",
                  type: "module",
                  dependencies: { apps: version },
                }),
              },
            ],
          }),
          200,
        ),
      );
      const path = `/dashboard/api/apps/${app.id}/schedules`;
      const run = (name: string) => Request.post(`${path}/${name}/run`);
      const enable = (name: string, scope: "app" | "user") =>
        Request.bodyJsonUnsafe(Request.patch(`${path}/${name}`), { enabled: true, scope });

      expect(yield* send(run("shared"), 404)).toMatchObject({ _tag: "ScheduleNotFound" });
      for (const [name, scope, actor] of [
        ["shared", "app", null],
        ["personal", "user", "local"],
      ] as const) {
        const { id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
          yield* send(enable(name, scope), 200),
        );
        expect(yield* send(run(name), 200)).toMatchObject({ id, name, actor });
      }
    }),
});

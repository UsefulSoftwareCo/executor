import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./schedule-oauth-inputs.verifies.ts";

const http = Effect.gen(function* () {
  const host = yield* localHost;
  const client = yield* host.http();
  return (request: Request.HttpClientRequest, status: number) =>
    Effect.gen(function* () {
      const response = yield* client.execute(request);
      expect(response.status, request.url).toBe(status);
      return yield* response.json;
    });
});

const invalid = (part: string, field: string) => ({
  _tag: "RequestInvalid",
  part,
  issues: [{ path: `$.${field}` }],
});

const source = `import { defineApp, mutation, userInterval, object, router } from "apps";
const send = mutation({ input: object({}) }, async () => ({ done: true }));
export default defineApp({}, async () => ({
  tools: router({ send }), schedules: { digest: userInterval({ minutes: 5 }, send, {}) }
}));`;

tests(declarations, {
  "schedule-parameters": () =>
    Effect.gen(function* () {
      const send = yield* http;
      const { version } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ version: Schema.String }),
      )(yield* send(Request.get("/api/framework/release"), 200));
      const deployed = yield* send(
        Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
          owner: "local",
          name: "Digest",
          files: [
            { path: "index.ts", content: source },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "digest",
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
        200,
      );
      const { app } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          app: Schema.Struct({ id: Schema.String }),
        }),
      )(deployed);
      const schedules = `/v1/apps/${app.id}/schedules`;
      const dashboard = `/dashboard/api/apps/${app.id}/schedules`;
      const configure = (name: string, actor = "local") =>
        Request.bodyJsonUnsafe(Request.patch(`${schedules}/${name}`), { actor, enabled: false });
      for (const nul of ["%00", "a%00b"]) {
        const copy = `${schedules}/digest/copies/${nul}`;
        const approval = `/dashboard/api/scheduled-runs/${nul}/approval`;
        for (const request of [
          configure(nul),
          Request.get(`${schedules}/${nul}/copy?actor=local`),
          Request.post(`${dashboard}/${nul}/run`),
        ])
          expect(yield* send(request, 400)).toMatchObject(invalid("path", "name"));
        for (const request of [
          Request.bodyJsonUnsafe(Request.patch(copy), { enabled: false }),
          Request.bodyJsonUnsafe(Request.post(`${copy}/run`), {}),
          Request.delete(copy),
        ])
          expect(yield* send(request, 400)).toMatchObject(invalid("path", "copy"));
        for (const request of [
          Request.get(approval),
          Request.bodyJsonUnsafe(Request.post(approval), { response: { action: "decline" } }),
        ])
          expect(yield* send(request, 400)).toMatchObject(invalid("path", "run"));
      }
      for (const path of ["digest/copy?actor=%00", "definitions?actor=a%00b"])
        expect(yield* send(Request.get(`${schedules}/${path}`), 400)).toMatchObject(
          invalid("query", "actor"),
        );
      expect(yield* send(configure("digest", "a\0b"), 400)).toMatchObject(invalid("body", "actor"));
      for (const name of ["missing", "%09"])
        expect(yield* send(configure(name), 404)).toMatchObject({ _tag: "ScheduleNotFound" });
      const saved = yield* send(configure("digest"), 200);
      expect(saved).toMatchObject({ name: "digest", actor: "local", enabled: false });
      expect(yield* send(Request.get(`${schedules}/digest/copy?actor=local`), 200)).toEqual(saved);
    }),
  "oauth-client-id": () =>
    Effect.gen(function* () {
      const send = yield* http;
      const path = "/v1/oauth-clients";
      const register = (clientId: string) =>
        Request.bodyJsonUnsafe(Request.post(path), {
          owner: "local",
          issuer: "https://issuer.invalid/",
          clientId,
          clientSecret: "synthetic\0secret",
        });
      const list = Request.get(`${path}?owner=local`);
      const before = yield* send(list, 200);
      expect(yield* send(register("a\0b"), 400)).toMatchObject(invalid("body", "clientId"));
      expect(yield* send(list, 200)).toEqual(before);
      const created = yield* send(register("valid"), 200);
      expect(created).toMatchObject({ clientId: "valid", hasSecret: true });
      const { id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
        created,
      );
      const edit = (clientId: string) =>
        Request.bodyJsonUnsafe(Request.patch(`${path}/${id}`), { owner: "local", clientId });
      expect(yield* send(edit("\0"), 400)).toMatchObject(invalid("body", "clientId"));
      expect(yield* send(list, 200)).toContainEqual(created);
      expect(yield* send(edit("renamed"), 200)).toMatchObject({
        id,
        clientId: "renamed",
        hasSecret: true,
      });
    }),
});

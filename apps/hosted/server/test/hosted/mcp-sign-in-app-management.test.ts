import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedAppTestHost, hostedTestHost, signInMcpClient, tests } from "@executor-js/lab";
import { SourceFiles, ToolName } from "@executor-js/sdk/contracts";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-sign-in-app-management.verifies.ts";

const setup = Effect.gen(function* () {
  const host = yield* hostedAppTestHost;
  const api = yield* host.api(HostedApi);
  const organization = OrganizationId.make(host.organization.id);
  const { version } = yield* api.framework.release({ params: { organization } });
  const files = (answer: number) =>
    SourceFiles.make([
      {
        path: "index.ts",
        content: `import { defineApp, object, query, router } from "apps";
export default defineApp({}, async () => ({ tools: router({ answer: query({ input: object({}) }, async () => ${answer}) }) }));`,
      },
      {
        path: "package.json",
        content: JSON.stringify({
          name: "answers",
          type: "module",
          dependencies: { apps: version },
        }),
      },
    ]);
  const { id: app } = yield* api.appManagement.create({
    params: { organization },
    payload: { name: "Answers", files: files(1) },
  });
  const params = { organization, app };
  yield* api.appManagement.deploy({ params, payload: { files: files(1) } });
  const person = yield* host.http();
  const saved = yield* person.execute(
    HttpClientRequest.bodyJsonUnsafe(
      HttpClientRequest.post(`/api/organizations/${organization}/mcp-connections`),
      {
        id: `answers-${app}`,
        name: "Answers only",
        apps: [{ app, runsAs: [{ kind: "app" }], tools: { kind: "all" } }],
      },
    ),
  );
  const { url } = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Struct({ url: Schema.String })),
  )(yield* saved.text);
  const client = yield* host.http({ credential: "none" });
  const root = `/api/organizations/${organization}`;
  const signedIn = (resource: string) =>
    signInMcpClient(client, person, { baseUrl: host.baseUrl, organization, resource }).pipe(
      Effect.map((token) => ({
        get: (path: string) =>
          client
            .execute(HttpClientRequest.get(path).pipe(HttpClientRequest.bearerToken(token)))
            .pipe(Effect.map((response) => response.status)),
        send: (method: "POST" | "DELETE", path: string, body: object) =>
          client
            .execute(
              HttpClientRequest.make(method)(path).pipe(
                HttpClientRequest.bearerToken(token),
                HttpClientRequest.bodyJsonUnsafe(body),
              ),
            )
            .pipe(Effect.map((response) => response.status)),
      })),
    );
  const answer = api.tools.call({
    params,
    payload: { tool: ToolName.make("answer"), input: {} },
  });
  return { app, root, target: `${root}/apps/${app}`, url, files, signedIn, answer };
});

const Operations = Schema.Struct({
  paths: Schema.Record(
    Schema.String,
    Schema.Record(
      Schema.String,
      Schema.Struct({
        security: Schema.optional(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
      }),
    ),
  ),
});

tests(declarations, {
  "all-apps-manages-apps-only": () =>
    Effect.gen(function* () {
      const { answer, files, root, signedIn, target, url } = yield* setup;
      const client = yield* signedIn(url.split("?")[0] ?? "");
      expect(yield* client.get("/api/context")).toBe(200);
      expect(yield* client.get(`${target}/workspace`)).toBe(200);
      expect(yield* client.send("POST", `${target}/deploy`, { files: files(2) })).toBe(200);
      expect(yield* answer).toBe(2);
      for (const path of [
        "/api/context/identity",
        `${root}/inventory`,
        `${root}/groups`,
        `${root}/mcp-connections`,
        `${root}/tool-calls`,
        `${target}/access`,
      ])
        expect(yield* client.get(path), path).toBe(401);
      expect(
        yield* client.send("POST", `${target}/tools/call`, { tool: "answer", input: {} }),
      ).toBe(401);
      expect(yield* client.send("DELETE", target, {})).toBe(401);
    }),
  "connection-only-lists-its-apps": () =>
    Effect.gen(function* () {
      const { answer, files, root, signedIn, target, url } = yield* setup;
      const client = yield* signedIn(url);
      expect(yield* client.get(`${root}/apps`)).toBe(200);
      for (const path of [`${target}/workspace`, `${target}/history`, `${target}/git`])
        expect(yield* client.get(path), path).toBe(403);
      expect(yield* client.send("POST", `${target}/deploy`, { files: files(2) })).toBe(403);
      expect(yield* client.send("POST", `${root}/apps`, { name: "Another", files: files(2) })).toBe(
        403,
      );
      expect(yield* answer).toBe(1);
    }),
  "document-names-the-sign-ins": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const http = yield* host.http({ credential: "none" });
      const response = yield* http.execute(HttpClientRequest.get("/openapi.json"));
      const { paths } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Operations))(
        yield* response.text,
      );
      const accepting = Object.entries(paths).flatMap(([path, methods]) =>
        Object.entries(methods).flatMap(([method, { security }]) =>
          security?.some((option) => "mcp" in option) === true
            ? [`${method} ${path.replace("/api/organizations/{organization}", "")}`]
            : [],
        ),
      );
      expect(accepting).toContain("get /api/context");
      expect(accepting).toContain("post /apps/{app}/deploy");
      expect(accepting).not.toContain("get /api/context/identity");
      expect(accepting).not.toContain("get /inventory");
      expect(accepting).not.toContain("delete /apps/{app}");
      expect(accepting).not.toContain("post /apps/{app}/tools/call");
    }),
});

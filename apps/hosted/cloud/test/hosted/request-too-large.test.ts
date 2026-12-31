import { expect } from "@effect/vitest";
import { hostedProduct, hostedTestHost, startFixedServer, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { organizationIconMaxBytes } from "@executor-js/hosted-server/organization-icon";
import { Effect, Exit, Redacted, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { type HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./request-too-large.verifies.ts";

const mebibyte = 1024 * 1024;
const pastTheDefault = "a".repeat(Math.floor(1.5 * mebibyte));
const workflowInputAtItsLimit = { text: "a".repeat(mebibyte - '{"text":""}'.length) };
const filler = new TextEncoder().encode("a".repeat(64 * 1024));

const bodyJustPast = (limit: number, head: string, tail: string) => {
  const ends = [new TextEncoder().encode(head), new TextEncoder().encode(tail)] as const;
  const fillers = Math.ceil(
    (limit + filler.length - ends[0].length - ends[1].length) / filler.length,
  );
  return HttpClientRequest.bodyStream(
    Stream.fromIterable([ends[0], ...Array.from({ length: fillers }, () => filler), ends[1]]),
    { contentType: "application/json" },
  );
};

const gzipped = (bytes: Uint8Array<ArrayBuffer>) =>
  Effect.promise(() =>
    new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  ).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

const answerTo = (http: HttpClient.HttpClient, path: string, body: unknown) =>
  http
    .execute(HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body)))
    .pipe(
      Effect.flatMap((answer) =>
        Effect.map(answer.text, (text) => ({ status: answer.status, text })),
      ),
    );

const appFiles = (name: string, apps: string) =>
  [
    {
      path: "index.ts",
      content: `import { defineApp } from "apps";\nexport default defineApp({}, {});\n`,
    },
    {
      path: "package.json",
      content: JSON.stringify({ name, type: "module", dependencies: { apps } }),
    },
  ] as const;

const forwardingApp = (
  origin: string,
) => `import { defineApp, object, query, router, string } from "apps";
export default defineApp({}, {
  tools: router({
    forward: query({ input: object({ text: string() }) }, async (_ctx, { text }) => {
      const answer = await fetch(${JSON.stringify(origin)}, { method: "POST", body: text });
      return { received: text.length, status: answer.status };
    }),
  }),
});
`;

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));
const Workspace = Schema.fromJsonString(
  Schema.Struct({ revision: Schema.Struct({ commit: Schema.String }) }),
);

const ApiRefusal = Schema.Struct({
  _tag: Schema.Literal("RequestTooLarge"),
  message: Schema.String,
});

const McpRefusal = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Unknown,
  error: Schema.Struct({ code: Schema.Number, message: Schema.String }),
});

tests(declarations, {
  "mcp-refuses-an-oversized-request": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http({ credential: "none" });
      const answer = yield* http.execute(
        HttpClientRequest.post("/mcp").pipe(
          HttpClientRequest.setHeaders({
            authorization: `Bearer ${Redacted.value(host.administratorCredential)}`,
            accept: "application/json, text/event-stream",
          }),
          bodyJustPast(
            64 * mebibyte,
            '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"call","arguments":{"calls":{"path":"tools.executor.skills","input":{"text":"',
            '"}}}}}',
          ),
        ),
      );
      const text = yield* answer.text;
      expect(answer.status).toBe(413);
      const refusal = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(McpRefusal))(text);
      expect(refusal.id).toBeNull();
      expect(refusal.error.code).toBe(-32600);
      expect(refusal.error.message).toContain("larger than 64 MiB");
      expect(refusal.error.message).toContain("Nothing was done.");
      const mcp = yield* host.mcp;
      const within = yield* mcp.callTool("skills", {});
      expect(host.normaliser.value(within)).toMatchObject({ isError: false });
    }),
  "sign-in-endpoints-refuse-an-oversized-body": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http({ credential: "none" });
      const answer = yield* http.execute(
        HttpClientRequest.post("/api/auth/request-password-reset").pipe(
          bodyJustPast(mebibyte, '{"email":"nobody@example.com","redirectTo":"/","note":"', '"}'),
        ),
      );
      const text = yield* answer.text;
      expect([answer.status, text]).toEqual([
        413,
        expect.stringContaining(`"code":"REQUEST_BODY_TOO_LARGE"`),
      ]);
    }),
  "api-refuses-a-body-over-the-default-limit": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http();
      const answer = yield* http.execute(
        HttpClientRequest.post(
          `/api/organizations/${encodeURIComponent(host.organization.id)}/groups`,
        ).pipe(bodyJustPast(mebibyte, '{"name":"', '"}')),
      );
      const text = yield* answer.text;
      expect(answer.status).toBe(413);
      const refusal = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ApiRefusal))(text);
      expect(refusal.message).toContain("larger than 1 MiB");
      expect(refusal.message).toContain("Nothing was done.");
    }),
  "api-body-limit-counts-the-bytes-sent": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http();
      const groups = `/api/organizations/${encodeURIComponent(host.organization.id)}/groups`;
      const named = (bytes: number) => `{"name":"${"a".repeat(bytes - '{"name":""}'.length)}"}`;
      const send = (body: Uint8Array, headers: Record<string, string> = {}) =>
        http
          .execute(
            HttpClientRequest.post(groups).pipe(
              HttpClientRequest.bodyUint8Array(body, "application/json"),
              HttpClientRequest.setHeaders(headers),
            ),
          )
          .pipe(
            Effect.flatMap((answer) =>
              Effect.map(answer.text, (text) => ({ status: answer.status, text })),
            ),
          );
      const encoder = new TextEncoder();
      const answers = [
        yield* send(encoder.encode(named(mebibyte - 1))),
        yield* send(encoder.encode(named(mebibyte))),
        yield* send(yield* gzipped(encoder.encode(named(8 * mebibyte))), {
          "content-encoding": "gzip",
        }),
      ];
      expect(answers.map(({ status }) => status)).toEqual([400, 400, 400]);
      expect(answers.map(({ text }) => text)).toEqual(
        answers.map(() => expect.not.stringContaining("RequestTooLarge")),
      );
    }),
  "app-source-is-read-past-the-default-limit": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http();
      const answer = yield* http.execute(
        HttpClientRequest.post(
          `/api/organizations/${encodeURIComponent(host.organization.id)}/apps/deploy`,
        ).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            name: "Notes",
            files: [{ path: "notes.md", content: "a".repeat(2 * mebibyte) }],
          }),
        ),
      );
      const text = yield* answer.text;
      expect([answer.status, text]).toEqual([400, expect.stringContaining("index.ts")]);
      const organization = encodeURIComponent(host.organization.id);
      const api = yield* host.api(HostedApi);
      const release = yield* api.framework.release({
        params: { organization: host.organization.id },
      });
      const files = [
        ...appFiles("notes", release.version),
        { path: "notes.md", content: pastTheDefault },
      ];
      const created = yield* answerTo(http, `/api/organizations/${organization}/apps`, {
        name: "Notes",
        files,
      });
      expect(created.status).toBe(200);
      const app = (yield* Schema.decodeUnknownEffect(Created)(created.text)).id;
      const workspace = yield* http
        .get(`/api/organizations/${organization}/apps/${app}/workspace`)
        .pipe(Effect.flatMap((answer) => answer.text));
      const source = yield* Schema.decodeUnknownEffect(Workspace)(workspace);
      const committed = yield* answerTo(
        http,
        `/api/organizations/${organization}/apps/${app}/commits`,
        {
          expected: source.revision.commit,
          files: [...files, { path: "more.md", content: pastTheDefault }],
          message: "More notes",
        },
      );
      expect(committed.status).toBe(200);
      const redeployed = yield* answerTo(
        http,
        `/api/organizations/${organization}/apps/${app}/deploy`,
        { files: [{ path: "notes.md", content: pastTheDefault }] },
      );
      expect([redeployed.status, redeployed.text]).toEqual([
        400,
        expect.stringContaining("index.ts"),
      ]);
    }),
  "inputs-are-read-past-the-default-limit": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http();
      const api = yield* host.api(HostedApi);
      const organization = host.organization.id;
      const release = yield* api.framework.release({ params: { organization } });
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: { name: "Inputs", files: appFiles("inputs", release.version) },
      });
      const prefix = `/api/organizations/${encodeURIComponent(organization)}/apps/${app.id}`;
      const input = { text: pastTheDefault };
      const answers = [
        yield* answerTo(http, `${prefix}/tools/call`, { tool: "notes", input }),
        yield* answerTo(http, `${prefix}/tools/run`, { tool: "notes", input }),
        yield* answerTo(http, `${prefix}/workflow-runs`, {
          workflow: "notes",
          input: workflowInputAtItsLimit,
        }),
        yield* answerTo(http, `${prefix}/data/query`, { name: "notes", input }),
        yield* answerTo(http, `${prefix}/data/mutate`, { name: "notes", input }),
        yield* answerTo(http, `${prefix}/data/subscribe`, { name: "notes", input }),
      ];
      expect(answers.map(({ text }) => text)).toEqual(
        answers.map(() => expect.stringContaining(`"_tag":"AppNotDeployed"`)),
      );
    }),
  "mcp-reads-a-request-past-the-default-limit": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const mcp = yield* host.mcp;
      const answer = yield* Effect.exit(
        mcp.callTool("call", {
          calls: { path: "tools.executor.skills.list", input: { text: "a".repeat(20 * mebibyte) } },
        }),
      );
      expect(Exit.isSuccess(answer)).toBe(true);
      if (Exit.isSuccess(answer))
        expect(host.normaliser.value(answer.value)).toMatchObject({
          structuredContent: { status: "completed" },
        });
    }),
  "large-tool-input-reaches-the-app-and-its-service": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http();
      const api = yield* host.api(HostedApi);
      const organization = host.organization.id;
      const service = yield* startFixedServer({ "/": {} }, { recordBodies: true });
      const release = yield* api.framework.release({ params: { organization } });
      const [, manifest] = appFiles("forwarder", release.version);
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "Forwarder",
          files: [{ path: "index.ts", content: forwardingApp(service.url) }, manifest],
        },
      });
      const params = { organization, app: app.id };
      const source = yield* api.appManagement.source({ params });
      yield* api.appManagement.deploy({ params, payload: { commit: source.revision.commit } });
      const input = { text: "a".repeat(10 * mebibyte) };
      const forwarded = { received: 10 * mebibyte, status: 200 };
      const prefix = `/api/organizations/${encodeURIComponent(organization)}/apps/${app.id}/tools`;
      const called = yield* answerTo(http, `${prefix}/call`, { tool: "forward", input });
      expect([called.status, called.text]).toEqual([200, JSON.stringify(forwarded)]);
      const ran = yield* answerTo(http, `${prefix}/run`, { tool: "forward", input });
      expect([ran.status, JSON.parse(ran.text)]).toEqual([
        200,
        expect.objectContaining({ status: "completed", value: forwarded }),
      ]);
      const mcp = yield* host.mcp;
      const answer = yield* Effect.exit(
        mcp.callTool("call", { calls: { path: `tools.${app.slug}.forward`, input } }),
      );
      expect(Exit.isSuccess(answer)).toBe(true);
      if (Exit.isSuccess(answer))
        expect(answer.value).toMatchObject({
          structuredContent: {
            status: "completed",
            execution: { ok: true, value: { ok: true, value: forwarded } },
          },
        });
      const arrived = (yield* service.exchanges).map(
        ({ requestBody }) => String(requestBody).length,
      );
      expect(arrived).toEqual([10 * mebibyte, 10 * mebibyte, 10 * mebibyte]);
    }),
  "organization-icons-up-to-their-limit-are-accepted": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const http = yield* host.http();
      const image = new Uint8Array(organizationIconMaxBytes);
      image.set([137, 80, 78, 71, 13, 10, 26, 10]);
      const icon = { bytes: Base64.encode(image) };
      const uploaded = yield* answerTo(
        http,
        `/api/organizations/${encodeURIComponent(host.organization.id)}/icon`,
        icon,
      );
      const created = yield* answerTo(http, "/api/onboarding/create", {
        name: "Lab icon",
        logo: icon,
      });
      expect([uploaded.status, uploaded.text, created.status]).toEqual([
        200,
        expect.stringContaining(`/icons/`),
        200,
      ]);
    }),
});

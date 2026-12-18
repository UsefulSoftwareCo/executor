import { expect } from "@effect/vitest";
import { localHost, serveNpmTarball, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./framework-modules.verifies.ts";

const greeter = `import { defineApp, query, router, string } from "apps";
import { JsonObject, wrap } from "apps/effect";

const greet = query(
  { description: "Greet a name", input: wrap(JsonObject, false), output: string() },
  async (_ctx, input) => "effect " + String(input.name),
);

export default defineApp({}, { tools: router({ greet }) });
`;

const targets = `import { defineApp, object, query, router, string } from "apps";
import { target } from "platform";
import { worker } from "platform/worker";
import { fallback } from "platform/fallback";

const identify = query(
  { description: "Identify the platform", input: object({}), output: string() },
  async () => [target, worker, fallback].join(" "),
);

export default defineApp({}, { tools: router({ identify }) });
`;

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Release = Schema.Struct({ version: Schema.String });

const deploy = (
  files: ReadonlyArray<{ path: string; content: string }>,
  dependencies: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const host = yield* localHost;
    const client = yield* host.http();
    const answer = (request: HttpClientRequest.HttpClientRequest) =>
      client.execute(request).pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({ status: response.status, text })),
        ),
        Effect.scoped,
        Effect.orDie,
      );
    const { version } = yield* answer(HttpClientRequest.get("/api/framework/release")).pipe(
      Effect.flatMap(({ text }) =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(Release))(text),
      ),
      Effect.orDie,
    );
    const deployed = yield* answer(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
        owner: "local",
        name: "Modules",
        files: [
          ...files,
          {
            path: "package.json",
            content: JSON.stringify({
              name: "modules",
              private: true,
              type: "module",
              dependencies: { apps: version, ...dependencies },
            }),
          },
        ],
      }),
    );
    expect(deployed.status, deployed.text).toBe(200);
    const { app } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(
      deployed.text,
    ).pipe(Effect.orDie);
    return (tool: string, input: Record<string, string>) =>
      answer(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/tools/call"), {
          app: app.id,
          tool,
          input,
        }),
      ).pipe(Effect.map(({ status, text }) => ({ status, body: JSON.parse(text) as unknown })));
  });

tests(declarations, {
  "effect-schema-input-loads": () =>
    Effect.gen(function* () {
      const call = yield* deploy([{ path: "index.ts", content: greeter }]);
      expect(yield* call("greet", { name: "Ada" })).toEqual({
        status: 200,
        body: { status: "completed", value: "effect Ada" },
      });
    }),
  "package-conditions": () =>
    Effect.gen(function* () {
      const platform = yield* serveNpmTarball({
        "package.json": JSON.stringify({
          name: "platform",
          version: "1.0.0",
          type: "module",
          exports: {
            ".": {
              workerd: "./workerd.js",
              worker: "./worker.js",
              browser: "./browser.js",
              default: "./fallback.js",
            },
            "./worker": { worker: "./worker.js", default: "./fallback.js" },
            "./fallback": { node: "./node.js", browser: "./browser.js", default: "./fallback.js" },
            "./id": { node: { default: "./node.js" }, default: "./id.js" },
            "./theme": { style: "./theme.css", default: "./id.js" },
          },
        }),
        "workerd.js": 'export const target = "workerd";',
        "worker.js": 'export const worker = "worker";',
        "browser.js": 'export const element = document.createElement("p");',
        "fallback.js": 'export const fallback = "default";',
        "node.js": 'export { randomUUID as id } from "node:crypto";',
        "id.js": "export const id = () => crypto.randomUUID();",
        "theme.css": "p { color: green; }",
      });
      const call = yield* deploy(
        [
          { path: "index.ts", content: targets },
          {
            path: "ui/index.html",
            content: '<!doctype html><script type="module" src="./main.ts"></script>',
          },
          {
            path: "ui/main.ts",
            content: `import { element } from "platform";
import { id } from "platform/id";
import "./theme.css";
element.textContent = id();
document.body.append(element);`,
          },
          { path: "ui/theme.css", content: '@import "platform/theme";' },
        ],
        { platform },
      );
      expect(yield* call("identify", {})).toEqual({
        status: 200,
        body: { status: "completed", value: "workerd worker default" },
      });
    }),
});

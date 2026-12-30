import { openapiToolNames as currentToolNames } from "apps/openapi";
import { openapiToolNames as beta69ToolNames } from "apps-beta-69/openapi";
import { Effect, Schema } from "effect";
import type { HostedApiDocument } from "@executor-js/hosted-server/contracts";
import {
  defaultExecutorAppSource,
  executorAppSource,
} from "../../server/src/implementation/executor-app.ts";
import { executorSelfHostApiDocument } from "../../self-host/src/contracts/api.ts";
import { executorCloudApiDocument as cloudAppsDocument } from "../src/contracts/api-apps.ts";
import { executorCloudApiDocument } from "../src/contracts/api.ts";

const origin = "https://executor.example";
const documents = {
  cloud: executorCloudApiDocument(origin),
  "cloud, new format": cloudAppsDocument(origin),
  "self-host": executorSelfHostApiDocument(origin, false),
  "self-host, new format": executorSelfHostApiDocument(origin, true),
} as unknown as Record<string, HostedApiDocument>;
const sources = { default: defaultExecutorAppSource, catalog: executorAppSource };
const compilers = { current: currentToolNames, "beta.69": beta69ToolNames };

const InstalledCopySettings = Schema.fromJsonString(
  Schema.Struct({
    source: Schema.Struct({ url: Schema.String }),
    allowedOrigin: Schema.String,
    securitySchemes: Schema.Struct({
      browserSession: Schema.Record(Schema.String, Schema.Json),
      oauth: Schema.Record(Schema.String, Schema.Json),
    }),
    methods: Schema.Record(
      Schema.String,
      Schema.Array(
        Schema.Struct({
          scheme: Schema.String,
          field: Schema.String,
          part: Schema.Literal("value"),
          prefix: Schema.String,
        }),
      ),
    ),
    oauth: Schema.Array(Schema.String),
    baseUrl: Schema.String,
  }),
);

const operationsOf = (document: HostedApiDocument) =>
  Object.entries(document.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .filter((key) => ["get", "post", "put", "patch", "delete"].includes(key))
      .map((method) => `${method.toUpperCase()} ${path}`),
  );

export const importedOperations = Effect.forEach(Object.entries(documents), ([host, document]) =>
  Effect.forEach(Object.entries(sources), ([copy, source]) =>
    Effect.gen(function* () {
      const { files } = yield* source(origin, document);
      const settings = yield* Schema.decodeUnknownEffect(InstalledCopySettings)(
        files.flatMap((file) =>
          file.path === "openapi.json" && "content" in file ? [file.content] : [],
        )[0],
      );
      return yield* Effect.forEach(Object.entries(compilers), ([version, toolNames]) =>
        Effect.promise(() =>
          toolNames({
            ...settings,
            fetch: () => Promise.resolve(Response.json(document)),
          }),
        ).pipe(
          Effect.map(({ skipped, tools }) => ({
            name: `${host}, ${copy} app, apps ${version}`,
            declared: operationsOf(document).length,
            leftOut: skipped.map(({ method, path, reason }) => `${method} ${path}: ${reason}`),
            tools: tools.map(({ method, methods, path, public: open }) => ({
              operation: `${method} ${path}`,
              methods,
              open,
            })),
          })),
        ),
      );
    }),
  ),
).pipe(Effect.map((results) => results.flat(2)));

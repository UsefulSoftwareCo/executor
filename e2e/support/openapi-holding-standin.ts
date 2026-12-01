import { holdingDocument } from "./openapi-holding-api.ts";

export const holdingStandInApp = (options: { readonly token: string; readonly api: string }) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "openapi-holding-standin",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Access } from "apps";
import { Effect, Layer, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
export const access = Access.declare({ public: ["/openapi.json", "/status", "/v1/*"] });
const token = ${JSON.stringify(options.token)};
const document = ${JSON.stringify(options.api === "" ? {} : holdingDocument(options.api))};
const report = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers["authorization"] !== \`Bearer \${token}\`)
    return HttpServerResponse.text("no", { status: 401 });
  const store = yield* KeyValueStore.KeyValueStore;
  const note = (key: string) => Effect.ignore(store.set(key, String(Date.now())));
  const body = Stream.concat(
    Stream.make(new TextEncoder().encode("the first part of a long report\\n")).pipe(
      Stream.tap(() => note("started")),
    ),
    Stream.never,
  ).pipe(Stream.ensuring(note("cancelled")));
  return HttpServerResponse.stream(body, { contentType: "text/plain" });
});
const status = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const started = yield* Effect.orElseSucceed(store.get("started"), () => undefined);
  const cancelled = yield* Effect.orElseSucceed(store.get("cancelled"), () => undefined);
  return HttpServerResponse.jsonUnsafe({
    started: started === undefined ? null : Number(started),
    cancelled: cancelled === undefined ? null : Number(cancelled),
  });
});
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/openapi.json", Effect.succeed(HttpServerResponse.jsonUnsafe(document))),
  HttpRouter.add("GET", "/status", status),
  HttpRouter.add("GET", "/v1/report", report),
);
`,
  },
];

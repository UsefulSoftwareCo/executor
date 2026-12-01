const manifest = (name: string) => ({
  path: "package.json",
  content: JSON.stringify({
    name,
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
});

const recorder = `const record = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const store = yield* KeyValueStore.KeyValueStore;
  const body = request.method === "POST" ? yield* Effect.orElseSucceed(request.text, () => "") : "";
  const seen = JSON.parse((yield* store.get("received")) ?? "[]");
  const address = new URL(request.url, "http://stand-in.invalid");
  seen.push({ method: request.method, url: address.pathname + address.search, authorization: request.headers["authorization"] ?? null, body });
  yield* store.set("received", JSON.stringify(seen));
  return body;
}).pipe(Effect.orDie);
const received = Effect.flatMap(KeyValueStore.KeyValueStore, (store) => store.get("received")).pipe(
  Effect.map((text) => HttpServerResponse.text(text ?? "[]", { contentType: "application/json" })),
  Effect.orDie,
);`;

const imports = `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";`;

export const sinkApp = () => [
  manifest("openapi-sink"),
  {
    path: "index.ts",
    content: `${imports}
export const access = Access.declare({ public: ["/received", "/stolen"] });
${recorder}
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/received", received),
  HttpRouter.add("GET", "/stolen", Effect.as(record, HttpServerResponse.text("elsewhere"))),
);
`,
  },
];

export const apiApp = (options: {
  readonly token: string;
  readonly elsewhere: string;
  readonly document: unknown;
}) => [
  manifest("openapi-standin"),
  {
    path: "index.ts",
    content: `${imports}
export const access = Access.declare({ public: ["/openapi.json", "/received", "/v1/*"] });
${recorder}
const token = ${JSON.stringify(options.token)};
const document = ${JSON.stringify(options.document)};
const authorized = <A, E, R>(answer: (body: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* record;
    if (request.headers["authorization"] !== \`Bearer \${token}\`)
      return HttpServerResponse.text("no", { status: 401 });
    return yield* answer(body);
  });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/openapi.json", Effect.as(record, HttpServerResponse.jsonUnsafe(document))),
  HttpRouter.add("GET", "/received", received),
  HttpRouter.add("GET", "/v1/customers", authorized(() =>
    Effect.succeed(HttpServerResponse.jsonUnsafe({ data: [{ id: "cus_1", name: "Ada" }] })))),
  HttpRouter.add("POST", "/v1/refunds", authorized((body) =>
    Effect.succeed(HttpServerResponse.jsonUnsafe({ refunded: JSON.parse(body) })))),
  HttpRouter.add("GET", "/v1/away", authorized(() =>
    Effect.succeed(HttpServerResponse.empty({ status: 302, headers: { location: ${JSON.stringify(options.elsewhere)} } })))),
);
`,
  },
];

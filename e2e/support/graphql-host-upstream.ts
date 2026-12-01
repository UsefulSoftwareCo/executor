import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Effect, Layer, Ref, Schema } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { createServer } from "node:http";

const named = (kind: string, name: string) => ({ kind, name, ofType: null });
const nonNull = (inner: object) => ({ kind: "NON_NULL", name: null, ofType: inner });
const listOf = (inner: object) => ({ kind: "LIST", name: null, ofType: inner });

const field = (
  name: string,
  description: string,
  type: object,
  args: ReadonlyArray<{ readonly name: string; readonly type: object }> = [],
) => ({
  name,
  description,
  args: args.map((arg) => ({ ...arg, description: null, defaultValue: null })),
  type,
  isDeprecated: false,
  deprecationReason: null,
});

const objectType = (name: string, fields: ReadonlyArray<object>) => ({
  kind: "OBJECT",
  name,
  description: null,
  fields,
  inputFields: null,
  interfaces: [],
  enumValues: null,
  possibleTypes: null,
});

const scalar = (name: string) => ({
  kind: "SCALAR",
  name,
  description: null,
  fields: null,
  inputFields: null,
  interfaces: null,
  enumValues: null,
  possibleTypes: null,
});

const issue = objectType("Issue", [
  field("id", "", nonNull(named("SCALAR", "ID"))),
  field("title", "", nonNull(named("SCALAR", "String"))),
  field("owner", "", nonNull(named("SCALAR", "String"))),
]);

const schemaFor = (withMutation: boolean) => ({
  __schema: {
    queryType: { name: "Query" },
    mutationType: withMutation ? { name: "Mutation" } : null,
    subscriptionType: null,
    directives: [],
    types: [
      scalar("ID"),
      scalar("String"),
      scalar("Int"),
      scalar("Boolean"),
      issue,
      objectType("Query", [
        field("viewer", "Who the caller is.", nonNull(named("SCALAR", "String"))),
        field(
          "issues",
          "List the caller's issues.",
          nonNull(listOf(nonNull(named("OBJECT", "Issue")))),
          [{ name: "first", type: named("SCALAR", "Int") }],
        ),
      ]),
      ...(withMutation
        ? [
            objectType("Mutation", [
              field("createIssue", "Create an issue.", nonNull(named("OBJECT", "Issue")), [
                { name: "title", type: nonNull(named("SCALAR", "String")) },
              ]),
            ]),
          ]
        : []),
    ],
  },
});

export interface GraphqlHostReceived {
  readonly member: string;
  readonly introspection: boolean;
  readonly query: string;
  readonly variables: unknown;
}

const Body = Schema.Struct({
  query: Schema.String,
  variables: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

export const graphqlHostUpstream = Effect.gen(function* () {
  const members = {
    many: `gql-many-${crypto.randomUUID()}`,
    few: `gql-few-${crypto.randomUUID()}`,
  };
  const received = yield* Ref.make<ReadonlyArray<GraphqlHostReceived>>([]);
  const handle = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const key = request.headers["x-member-key"];
    const member = key === members.many ? "many" : key === members.few ? "few" : undefined;
    if (member === undefined)
      return HttpServerResponse.jsonUnsafe(
        { errors: [{ message: "unknown key" }] },
        { status: 401 },
      );
    const body = yield* Effect.orDie(
      Effect.flatMap(request.json, Schema.decodeUnknownEffect(Body)),
    );
    const introspection = body.query.includes("__schema");
    yield* Ref.update(received, (all) => [
      ...all,
      { member, introspection, query: body.query, variables: body.variables ?? {} },
    ]);
    if (introspection) return HttpServerResponse.jsonUnsafe({ data: schemaFor(member === "many") });
    const root = /^\s*(?:(query|mutation)\b[^{]*)?\{\s*(\w+)/u.exec(body.query);
    const operation = root === null ? undefined : (root[1] ?? "query");
    const name = root?.[2];
    if (operation === "query" && name === "viewer")
      return HttpServerResponse.jsonUnsafe({ data: { viewer: member } });
    if (operation === "query" && name === "issues")
      return HttpServerResponse.jsonUnsafe({
        data: { issues: [{ id: "1", title: `First of ${member}`, owner: member }] },
      });
    if (operation === "mutation" && name === "createIssue" && member === "many")
      return HttpServerResponse.jsonUnsafe({
        data: {
          createIssue: { id: "2", title: String(body.variables?.["title"] ?? ""), owner: member },
        },
      });
    return HttpServerResponse.jsonUnsafe({ errors: [{ message: `Cannot query ${name ?? ""}` }] });
  });
  const services = yield* Layer.build(
    HttpRouter.serve(Layer.mergeAll(HttpRouter.add("POST", "/graphql", handle)), {
      disableLogger: true,
      disableListenLog: true,
    }).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }))),
  );
  const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
  if (!("port" in server.address))
    return yield* Effect.die("The GraphQL stand-in requires a TCP listener");
  return {
    url: `http://127.0.0.1:${server.address.port}/graphql`,
    keys: members,
    received: Ref.get(received),
    forget: Ref.set(received, []),
  };
});

export const graphqlToolsManifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "graphql-tools",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

export const graphqlToolsApp = (url: string, askAbout: ReadonlyArray<string> = []) => ({
  path: "index.ts",
  content: `import { Accounts, McpServer, Provider } from "apps";
import { GraphQl } from "apps/graphql";
import { Effect, Layer, Redacted } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientRequest } from "effect/http";

export const accounts = Accounts.declare({
  user: { work: Provider.apiKey({ name: "Work", label: "Work key" }) },
});

export const app = GraphQl.tools({
  prefix: "tracker",
  description: "The tracker's issues, as each member sees them.",
  url: ${JSON.stringify(url)},
  ${askAbout.length === 0 ? "" : `approval: ({ tool }) => (${JSON.stringify(askAbout)}.includes(tool) ? "ask" : undefined),`}
  http: Effect.flatMap(accounts.user.work.mine, (account) =>
    Effect.map(HttpClient.HttpClient, (client) =>
      HttpClient.mapRequestEffect(client, (request) =>
        Effect.map(account.credential, (credential) =>
          HttpClientRequest.setHeader(request, "x-member-key", Redacted.value(credential.token)),
        ),
      ),
    ),
  ),
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "graphql-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
});

export const graphqlStandInApp = (keys: { readonly many: string; readonly few: string }) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "graphql-stand-in",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";

export const access = Access.declare({ public: ["/graphql", "/received"] });

const members: Record<string, "many" | "few"> = ${JSON.stringify({ [keys.many]: "many", [keys.few]: "few" })};
const schemas = { many: ${JSON.stringify(schemaFor(true))}, few: ${JSON.stringify(schemaFor(false))} };

const recorded = Effect.flatMap(KeyValueStore.KeyValueStore, (store) =>
  Effect.map(store.get("received"), (text) => (text === undefined ? [] : JSON.parse(text))),
);

const graphql = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const member = members[request.headers["x-member-key"] ?? ""];
  if (member === undefined)
    return HttpServerResponse.jsonUnsafe({ errors: [{ message: "unknown key" }] }, { status: 401 });
  const body = (yield* Effect.orDie(request.json)) as { query: string; variables?: Record<string, unknown> };
  const introspection = body.query.includes("__schema");
  const store = yield* KeyValueStore.KeyValueStore;
  const before = yield* recorded;
  yield* store.set(
    "received",
    JSON.stringify([...before, { member, introspection, query: body.query, variables: body.variables ?? {} }]),
  );
  if (introspection) return HttpServerResponse.jsonUnsafe({ data: schemas[member] });
  const root = /^\\s*(?:(query|mutation)\\b[^{]*)?\\{\\s*(\\w+)/u.exec(body.query);
  const operation = root === null ? undefined : (root[1] ?? "query");
  const name = root?.[2];
  if (operation === "query" && name === "viewer") return HttpServerResponse.jsonUnsafe({ data: { viewer: member } });
  if (operation === "query" && name === "issues")
    return HttpServerResponse.jsonUnsafe({ data: { issues: [{ id: "1", title: "First of " + member, owner: member }] } });
  if (operation === "mutation" && name === "createIssue" && member === "many")
    return HttpServerResponse.jsonUnsafe({
      data: { createIssue: { id: "2", title: String(body.variables?.["title"] ?? ""), owner: member } },
    });
  return HttpServerResponse.jsonUnsafe({ errors: [{ message: "Cannot query " + (name ?? "") }] });
}).pipe(Effect.orDie);

export const app = Layer.mergeAll(
  HttpRouter.add("POST", "/graphql", graphql),
  HttpRouter.add("GET", "/received", Effect.map(Effect.orDie(recorded), (all) => HttpServerResponse.jsonUnsafe(all))),
  HttpRouter.add("DELETE", "/received", Effect.flatMap(KeyValueStore.KeyValueStore, (store) =>
    Effect.as(Effect.orDie(store.remove("received")), HttpServerResponse.empty({ status: 204 })))),
);
`,
  },
];

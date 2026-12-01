import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { buildSchema, graphql, type GraphQLSchema } from "graphql";

const extraFields = Number(process.env.GRAPHQL_EXTRA_FIELDS ?? "0");

const extra = Array.from(
  { length: extraFields },
  (_, index) =>
    `  "Generated field ${index}, for a large schema."\n  field_${index}(first: Int, after: String, filter: IssueFilter): [Issue!]!`,
).join("\n");

const full = buildSchema(`
  enum State { OPEN CLOSED }
  type Issue { id: ID! title: String! state: State! owner: String! labels: [String!]! }
  input IssueFilter { state: State titleContains: String }
  input CreateIssueInput { title: String! state: State = OPEN }
  type Query {
    "Who the caller is."
    viewer: String!
    "List issues."
    issues(first: Int = 10, filter: IssueFilter): [Issue!]!
    "One issue."
    issue(id: ID!): Issue
${extra}
  }
  type Mutation {
    "Create an issue."
    createIssue(input: CreateIssueInput!): Issue!
    "Delete an issue."
    deleteIssue(id: ID!): Boolean!
  }
`);

const few = buildSchema(`
  type Issue { id: ID! title: String! }
  type Query {
    "Who the caller is."
    viewer: String!
    "Issues assigned to the caller."
    assigned: [Issue!]!
  }
`);

const members: Record<string, { readonly member: string; readonly schema: GraphQLSchema }> = {
  "Bearer token-many": { member: "many", schema: full },
  "Bearer token-few": { member: "few", schema: few },
};

interface Received {
  readonly path: string;
  readonly member: string;
  readonly authorization: string | null;
  readonly status: number;
  readonly introspection: boolean;
  readonly query: string;
  readonly variables: unknown;
}

const received: Array<Received> = [];
const state: {
  redirect: string | null;
  redirectOnly: string | null;
  failWith: number | null;
  failOnly: string | null;
  introspectionError: string | null;
  introspectionErrorOnly: string | null;
  hostileIntrospection: "deep" | "wide" | "huge" | null;
  errors: boolean | string;
  hang: boolean;
  stallBody: boolean;
} = {
  hang: false,
  stallBody: false,
  redirect: null,
  redirectOnly: null,
  failWith: null,
  failOnly: null,
  introspectionError: null,
  introspectionErrorOnly: null,
  hostileIntrospection: null,
  errors: false,
};
const issues = [
  { id: "1", title: "First", state: "OPEN", labels: ["bug"] },
  { id: "2", title: "Second", state: "CLOSED", labels: [] },
];

const generated = Object.fromEntries(
  Array.from({ length: extraFields }, (_, index) => [`field_${index}`, () => []]),
);

const rootFor = (member: string) => ({
  ...generated,
  viewer: () => member,
  issues: (args: { first?: number; filter?: { state?: string; titleContains?: string } }) =>
    issues
      .filter((issue) => args.filter?.state === undefined || issue.state === args.filter.state)
      .filter(
        (issue) =>
          args.filter?.titleContains === undefined ||
          issue.title.includes(args.filter.titleContains),
      )
      .slice(0, args.first ?? 10)
      .map((issue) => ({ ...issue, owner: member })),
  issue: (args: { id: string }) => {
    const found = issues.find((issue) => issue.id === args.id);
    return found === undefined ? null : { ...found, owner: member };
  },
  assigned: () => issues.map(({ id, title }) => ({ id, title })),
  createIssue: (args: { input: { title: string; state?: string } }) => ({
    id: "3",
    title: args.input.title,
    state: args.input.state ?? "OPEN",
    owner: member,
    labels: [],
  }),
  deleteIssue: () => true,
});

const hostileAnswer = (kind: "deep" | "wide" | "huge") => {
  const scalar = { kind: "SCALAR", name: "String", ofType: null };
  let deep: Record<string, unknown> = scalar;
  for (let level = 0; level < (kind === "deep" ? 20_000 : 0); level++)
    deep = { kind: "LIST", name: null, ofType: deep };
  const fields = Array.from({ length: kind === "wide" ? 20_000 : 1 }, (_, index) => ({
    name: `field${index}`,
    description: null,
    args: [],
    type: kind === "deep" ? deep : scalar,
  }));
  const text = JSON.stringify({
    data: {
      __schema: {
        queryType: { name: "Query" },
        mutationType: null,
        types: [
          { kind: "OBJECT", name: "Query", fields, inputFields: null, enumValues: null },
          scalar,
        ],
      },
    },
  });
  return kind === "huge" ? text.replace("{", `{${" ".repeat(40 * 1024 * 1024)}`) : text;
};

const reply = (outgoing: ServerResponse, status: number, body: unknown, headers = {}) => {
  outgoing.writeHead(status, { "content-type": "application/json", ...headers });
  outgoing.end(JSON.stringify(body));
};

const control = (incoming: IncomingMessage, body: string, outgoing: ServerResponse) => {
  if (incoming.method === "GET") return reply(outgoing, 200, received);
  const change = JSON.parse(body) as Partial<typeof state> & { readonly forget?: boolean };
  if (change.forget === true) received.length = 0;
  if ("redirect" in change) {
    state.redirect = change.redirect ?? null;
    state.redirectOnly = change.redirectOnly ?? null;
  }
  if ("failWith" in change) state.failWith = change.failWith ?? null;
  if ("failWith" in change) state.failOnly = change.failOnly ?? null;
  if ("errors" in change) state.errors = change.errors ?? false;
  if ("hostileIntrospection" in change) {
    state.hostileIntrospection = change.hostileIntrospection ?? null;
    state.introspectionErrorOnly = change.introspectionErrorOnly ?? null;
  }
  if ("introspectionError" in change) {
    state.introspectionError = change.introspectionError ?? null;
    state.introspectionErrorOnly = change.introspectionErrorOnly ?? null;
  }
  if ("hang" in change) state.hang = change.hang ?? false;
  if ("stallBody" in change) state.stallBody = change.stallBody ?? false;
  return reply(outgoing, 200, state);
};

const serveGraphql = (incoming: IncomingMessage, body: string, outgoing: ServerResponse) => {
  const authorization = incoming.headers.authorization ?? null;
  const caller = authorization === null ? undefined : members[authorization];
  const parsed = JSON.parse(body.length === 0 ? "{}" : body) as {
    query?: string;
    variables?: Record<string, unknown>;
  };
  const query = parsed.query ?? "";
  const path = incoming.url ?? "/";
  const record = (status: number) =>
    received.push({
      path,
      member: caller?.member ?? (authorization === null ? "open" : "unknown"),
      authorization,
      status,
      introspection: query.includes("__schema"),
      query,
      variables: parsed.variables ?? {},
    });
  if (
    state.redirect !== null &&
    path === "/graphql" &&
    (state.redirectOnly === null || state.redirectOnly === (caller?.member ?? "open"))
  ) {
    record(307);
    outgoing.writeHead(307, { location: state.redirect });
    return outgoing.end();
  }
  if (authorization !== null && caller === undefined) {
    record(401);
    return reply(outgoing, 401, { errors: [{ message: "bad token" }] });
  }
  if (state.hang && !query.includes("__schema")) {
    record(0);
    return;
  }
  if (state.stallBody && !query.includes("__schema")) {
    record(200);
    outgoing.writeHead(200, { "content-type": "application/json" });
    outgoing.write('{"data":');
    return;
  }
  if (
    state.failWith !== null &&
    (state.failOnly === null || state.failOnly === (caller?.member ?? "open"))
  ) {
    record(state.failWith);
    return reply(outgoing, state.failWith, { message: "internal detail that must not leak" });
  }
  if (
    state.hostileIntrospection !== null &&
    query.includes("__schema") &&
    (state.introspectionErrorOnly === null ||
      state.introspectionErrorOnly === (caller?.member ?? "open"))
  ) {
    record(200);
    outgoing.writeHead(200, { "content-type": "application/json" });
    return outgoing.end(hostileAnswer(state.hostileIntrospection));
  }
  if (
    state.introspectionError !== null &&
    query.includes("__schema") &&
    (state.introspectionErrorOnly === null ||
      state.introspectionErrorOnly === (caller?.member ?? "open"))
  ) {
    record(200);
    return reply(outgoing, 200, {
      data: null,
      errors: [
        { message: state.introspectionError, extensions: { code: state.introspectionError } },
      ],
    });
  }
  record(200);
  if (state.errors && !query.includes("__schema"))
    return reply(outgoing, 200, {
      data: null,
      errors: [
        {
          message: "Issue is locked",
          path: ["issue"],
          extensions: { code: typeof state.errors === "string" ? state.errors : "LOCKED" },
        },
      ],
    });
  void graphql({
    schema: caller?.schema ?? full,
    source: query,
    rootValue: rootFor(caller?.member ?? "open"),
    variableValues: parsed.variables ?? {},
  }).then((result) => reply(outgoing, 200, result));
};

const server = createServer((incoming, outgoing) => {
  const chunks: Array<Buffer> = [];
  incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
  incoming.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    if (incoming.url === "/control") return control(incoming, body, outgoing);
    return serveGraphql(incoming, body, outgoing);
  });
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  console.log(
    JSON.stringify({ port: typeof address === "object" && address !== null ? address.port : 0 }),
  );
});

import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./router-account-input.verifies.ts";

const operations = `router({
  authors: query({ description: "List authors", input: object({}) }, async () => ["poetry"]),
  find: query(
    { description: "Find books", input: object({ text: string(), limit: number().optional() }) },
    async (_context, { text }) => [text],
  ),
})`;
const imports = `accountRouter, defineApp, defineProvider, number, object, query, router, secrets, string`;
const books = `
import { ${imports} } from "apps";

const library = defineProvider({
  name: "Library",
  auth: { key: secrets({ label: "Key", fields: object({ key: string() }) }) },
  health: async () => {},
});
export default defineApp({ user: { accounts: { service: library.many() } } }, async ({ user, signal }) => ({
  tools: await accountRouter(user?.accounts.service ?? [], () => ${operations}, { signal }),
}));
`;
const plain = `
import { ${imports} } from "apps";

export default defineApp({}, { tools: ${operations} });
`;

const mixed = `
import { ${imports} } from "apps";

const library = defineProvider({
  name: "Library",
  auth: { key: secrets({ label: "Key", fields: object({ key: string() }) }) },
  health: async () => {},
});
export default defineApp({ user: { accounts: { service: library.many() } } }, async ({ user, signal }) => ({
  tools: router({
    greet: query({ description: "Greet", input: object({ name: string().optional() }) }, async (_context, { name }) => [name ?? "nobody"]),
    shelf: await accountRouter(user?.accounts.service ?? [], () => ${operations}, { signal }),
  }),
}));
`;

const wordy = `
import { ${imports} } from "apps";

const report = query(
  {
    description: "Report",
    input: object({
      first_reporting_date: string(),
      final_reporting_date: string(),
      reporting_branch_name: string(),
      include_archived_borrowers: string(),
    }),
  },
  async () => "ok",
);
export default defineApp({}, {
  tools: router({
    ${Array.from({ length: 8 }, (_, index) => `summarise_monthly_library_loans_${index}: report`).join(", ")},
  }),
});
`;

const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
const Id = Schema.Struct({ id: Schema.String });
const Listed = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        inputSchema: Schema.Record(Schema.String, Schema.Unknown),
      }),
    ),
  }),
});
const Called = Schema.Struct({ result: Schema.Struct({ structuredContent: Schema.Unknown }) });
const Answered = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optional(Schema.Boolean),
    content: Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
    structuredContent: Schema.optional(Schema.Unknown),
  }),
});

const connected = Effect.gen(function* () {
  const host = yield* localHost;
  const client = yield* host.http();
  const sent = (request: Request.HttpClientRequest) =>
    Effect.gen(function* () {
      const response = yield* client.execute(request);
      const text = yield* response.text;
      expect(response.status, text).toBe(200);
      return text;
    }).pipe(Effect.scoped);
  const { version } = yield* decode(
    Schema.Struct({ version: Schema.String }),
    yield* sent(Request.get("/api/framework/release")),
  );
  const deploy = (name: string, source: string) =>
    sent(
      Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
        owner: "local",
        name,
        files: [
          { path: "index.ts", content: source },
          {
            path: "package.json",
            content: JSON.stringify({
              name: "app",
              type: "module",
              dependencies: { apps: version },
            }),
          },
        ],
      }),
    ).pipe(
      Effect.flatMap((text) => decode(Schema.Struct({ app: Id }), text)),
      Effect.map(({ app }) => app.id),
    );
  const link = (app: string, label: string) =>
    sent(
      Request.bodyJsonUnsafe(
        Request.post(`/dashboard/api/apps/${app}/accounts/user/service/connections`),
        { method: "key", fields: { key: label }, label },
      ),
    ).pipe(
      Effect.flatMap((text) => decode(Id, text)),
      Effect.map(({ id }) => id),
    );
  const rpc = (method: string, params: { readonly name?: string; readonly arguments?: object }) =>
    sent(
      Request.post("/mcp?tool_mode=optimized").pipe(
        Request.setHeaders({
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          ...(params.name === undefined ? {} : { "mcp-name": params.name }),
        }),
        Request.bodyJsonUnsafe({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "lab", version: "1" },
            },
          },
        }),
      ),
    ).pipe(
      Effect.map(
        (text) =>
          text
            .split("\n")
            .find((line) => line.startsWith("data:"))
            ?.slice("data:".length) ?? text,
      ),
    );
  const listed = rpc("tools/list", {}).pipe(
    Effect.flatMap((text) => decode(Listed, text)),
    Effect.map(
      ({ result }) =>
        (name: string) =>
          result.tools.find((tool) => tool.name === name),
    ),
  );
  return { deploy, link, rpc, listed };
});

tests(declarations, {
  "app-tool-describes-the-account-to-choose": () =>
    Effect.gen(function* () {
      const { deploy, link, rpc, listed } = yield* connected;
      const app = yield* deploy("Books", books);
      yield* deploy("Plain", plain);
      yield* deploy("Wordy", wordy);
      const home = yield* link(app, "Home");
      const work = yield* link(app, "Work");

      const named = yield* listed;

      expect(named("books")?.description).toContain("authors(), find(text, limit?).");
      expect(named("books")?.description).toContain("Pass { operation, accountId, input }");
      const chosen = {
        type: "string",
        description: expect.stringMatching(
          new RegExp(`Linked: (?=.*${home} \\(Home\\))(?=.*${work} \\(Work\\))`, "u"),
        ),
      };
      expect(named("books")?.inputSchema).toMatchObject({ properties: { accountId: chosen } });
      expect(named("plain")?.description).toContain("authors(), find(text, limit?).");
      expect(named("plain")?.inputSchema).not.toHaveProperty("properties.accountId");

      const long = named("wordy")?.description ?? "";
      expect(long.length).toBeLessThanOrEqual(1_000);
      expect(long).toMatch(
        /include_archived_borrowers\), \+\d more\. Pass \{ operation, input \}.* as input\.$/u,
      );

      const called = yield* rpc("tools/call", {
        name: "books",
        arguments: { operation: "find", accountId: work, input: { text: "sonnets" } },
      }).pipe(Effect.flatMap((text) => decode(Called, text)));
      expect(called.result.structuredContent).toMatchObject({
        execution: { value: { ok: true, value: ["sonnets"] } },
      });
    }),
  "app-tool-says-to-ask-which-account": () =>
    Effect.gen(function* () {
      const { deploy, link, listed } = yield* connected;
      const app = yield* deploy("Books", books);
      const choosing = {
        properties: {
          accountId: {
            description: expect.stringContaining(
              "Use the one the request points to. Only if nothing in it does, ask the user before creating, changing or sending anything. Name the account you used in your reply.",
            ),
          },
        },
      };
      yield* link(app, "Home");
      const single = yield* listed;
      expect(single("books")?.inputSchema).toHaveProperty("properties.accountId");
      expect(single("books")?.inputSchema).not.toMatchObject(choosing);

      yield* link(app, "Work");
      const several = yield* listed;
      expect(several("books")?.inputSchema).toMatchObject(choosing);
    }),
  "app-tool-runs-with-one-account-or-not-at-all": () =>
    Effect.gen(function* () {
      const { deploy, link, rpc } = yield* connected;
      const app = yield* deploy("Books", books);
      const home = yield* link(app, "Home");
      const work = yield* link(app, "Work");
      yield* link(yield* deploy("Mixed", mixed), "Home");
      const text = { text: "sonnets" };
      const called = (name: string, given: object) =>
        rpc("tools/call", { name, arguments: given }).pipe(
          Effect.flatMap((answer) => decode(Answered, answer)),
          Effect.map(({ result }) => result),
        );
      const ran = { structuredContent: { execution: { value: { ok: true, value: ["sonnets"] } } } };

      for (const same of [
        { input: { accountId: work, input: text } },
        { accountId: work, input: { accountId: work, input: text } },
        { accountId: work, input: { accountId: work, ...text } },
      ])
        expect(yield* called("books", { operation: "find", ...same })).toMatchObject(ran);

      for (const different of [
        { accountId: home, input: { accountId: work, input: text } },
        { accountId: home, input: { accountId: work, ...text } },
      ]) {
        const refused = yield* called("books", { operation: "find", ...different });
        expect(refused).toMatchObject({ isError: true });
        expect(refused.content[0]?.text).toContain("two different accounts, so nothing ran");
      }

      expect(
        yield* called("mixed", { operation: "greet", accountId: home, input: { name: "sonnets" } }),
      ).toMatchObject(ran);
    }),
});

import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./tool-search.verifies.ts";

const ledger = `import { defineApp, object, query, router, string } from "apps";

const record_invoice = query(
  { description: "Record an invoice for a customer", input: object({ customer: string() }) },
  async (_ctx, { customer }) => ({ recorded: customer }),
);
const list_entries = query(
  { description: "List the entries kept so far", input: object({}) },
  async () => ({ entries: [] }),
);

export default defineApp({}, { tools: router({ record_invoice, list_entries }) });
`;

const weather = `import { defineApp, object, query, router, string } from "apps";

const forecast = query(
  { description: "Forecast tomorrow for a city", input: object({ city: string() }) },
  async (_ctx, { city }) => ({ city, sky: "clear" }),
);
const invoice_storms = query(
  { description: "Bill a customer for storm cover on an invoice", input: object({ city: string() }) },
  async (_ctx, { city }) => ({ city, billed: true }),
);

export default defineApp({}, { tools: router({ forecast, invoice_storms }) });
`;

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Release = Schema.Struct({ version: Schema.String });
const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
});

tests(declarations, {
  "ranks-by-tool-and-app-words": () =>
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
      const packageJson = JSON.stringify({
        name: "app",
        private: true,
        type: "module",
        dependencies: { apps: version },
      });
      const deploy = (name: string, content: string) =>
        answer(
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
            owner: "local",
            name,
            files: [
              { path: "index.ts", content },
              { path: "package.json", content: packageJson },
            ],
          }),
        ).pipe(
          Effect.tap(({ status, text }) =>
            status === 200
              ? Effect.void
              : Effect.die(new Error(`deploying ${name} answered ${status}: ${text}`)),
          ),
          Effect.flatMap(({ text }) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(text),
          ),
          Effect.orDie,
        );
      yield* deploy("Ledger", ledger);
      yield* deploy("Weather", weather);
      const mcp = yield* host.mcp;
      const paths = (query: string) =>
        mcp.callTool("search", { query }).pipe(
          Effect.map(
            (result) => (result as { readonly structuredContent: unknown }).structuredContent,
          ),
          Effect.flatMap(Schema.decodeUnknownEffect(Page)),
          Effect.map((page) => page.items.map((item) => item.path)),
        );
      expect({
        "a tool's own words": yield* paths("invoice customer"),
        "an app's name": yield* paths("ledger"),
        "an app's name and a tool's words": yield* paths("ledger invoice"),
        "words no tool has": yield* paths("zzqxv quantum"),
      }).toMatchInlineSnapshot(`
        {
          "a tool's own words": [
            "tools.ledger.record_invoice",
            "tools.weather.invoice_storms",
          ],
          "an app's name": [
            "tools.ledger.list_entries",
            "tools.ledger.record_invoice",
          ],
          "an app's name and a tool's words": [
            "tools.ledger.record_invoice",
            "tools.ledger.list_entries",
            "tools.weather.invoice_storms",
          ],
          "words no tool has": [],
        }
      `);
    }),
});

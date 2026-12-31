import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import {
  freshConnectionHttpClient,
  type McpDriver,
  olderDataArchive,
  olderDataFacts,
} from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { journey } from "../src/implementation/harness.ts";
import { onLocal, onSelfHost } from "../src/journeys/older-data.ts";
import { openAppTab } from "./support/dashboard.ts";
import { signInWithPassword } from "./support/hosted.ts";
import { callRow } from "./support/hosted-pages.ts";

const App = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  activeVersion: Schema.NullOr(Schema.String),
});
const ToolCalls = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String, tool: Schema.NullOr(Schema.String) })),
});
const Executed = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Array(
      Schema.Struct({
        ok: Schema.Boolean,
        value: Schema.optionalKey(Schema.Unknown),
        error: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  }),
});

interface Server {
  readonly url: string;
  readonly key: Redacted.Redacted<string>;
  readonly apps: string;
  readonly accounts: ReadonlyArray<string>;
  readonly clients: string;
  readonly calls: string;
}

const read = (server: Server, path: string) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
    const answer = yield* http.execute(
      HttpClientRequest.get(`${server.url}${path}`).pipe(HttpClientRequest.bearerToken(server.key)),
    );
    const text = yield* answer.text;
    expect(`GET ${path} with the key from before the update: ${answer.status}`).toBe(
      `GET ${path} with the key from before the update: 200`,
    );
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text);
  });

const saved = (server: Server) =>
  Effect.gen(function* () {
    const apps = yield* read(server, server.apps).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(App))),
    );
    const accounts = yield* Effect.forEach(server.accounts, (path) => read(server, path));
    const clients = yield* read(server, server.clients);
    const calls = yield* read(server, `${server.calls}?range=30d`).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ToolCalls)),
    );
    return { apps, accounts, clients, calls: calls.items };
  });

// external: calls sent together run at the same time, so Activity could list them in either order.
const callLedger = (mcp: McpDriver, release: string) =>
  Effect.gen(function* () {
    const result = (tool: string) =>
      mcp.call("call", { calls: [{ path: `tools.ledger.${tool}`, input: {} }] }).pipe(
        Effect.flatMap((answer) => Schema.decodeUnknownEffect(Executed)(answer.raw)),
        Effect.map(({ execution }) => JSON.stringify(execution.value[0])),
      );
    expect(
      yield* result("holder"),
      "a tool of the app, called with the account linked before the update",
    ).toBe(JSON.stringify({ ok: true, value: { holder: "ada" } }));
    expect(
      yield* result("lines"),
      "the line the app saved in its own database before the update",
    ).toBe(
      JSON.stringify({ ok: true, value: [{ line: `Opened with ${release.replace("-", " ")}` }] }),
    );
  });

const seeAccounts = (page: Parameters<typeof callRow>[0]) =>
  page.getByRole("region", { name: "Your accounts" }).waitFor();
const seeCalls = async (page: Parameters<typeof callRow>[0]) => {
  await callRow(page, "holder").waitFor();
  await callRow(page, "lines").waitFor();
};

const holds = (state: Effect.Success<ReturnType<typeof saved>>) => {
  expect(
    state.apps.map((app) => app.name),
    "the apps",
  ).toContain("Ledger");
  expect(JSON.stringify(state.accounts), "the linked account").toContain("Ada's account");
  expect(JSON.stringify(state.clients), "the saved sign-in client").toContain("made-up-client");
  expect(
    state.calls.map((call) => call.tool),
    "the call made before the update",
  ).toContain("note");
};

const unchanged = (
  before: Effect.Success<ReturnType<typeof saved>>,
  after: Effect.Success<ReturnType<typeof saved>>,
) => {
  for (const part of ["apps", "accounts", "clients", "calls"] as const)
    expect(JSON.stringify(after[part], null, 2), `the ${part} after a second start`).toBe(
      JSON.stringify(before[part], null, 2),
    );
};

for (const declaration of onLocal)
  journey(declaration, ({ local, mcp, web }) =>
    Effect.gen(function* () {
      const older = yield* olderDataFacts(olderDataArchive("local", declaration.olderData)).pipe(
        Effect.provide(NodeServices.layer),
      );
      const server: Server = {
        url: local.url,
        key: Redacted.make(older.apiKey),
        apps: "/v1/apps",
        accounts: ["/v1/accounts?owner=local"],
        clients: "/v1/oauth-clients?owner=local",
        calls: "/dashboard/api/tool-calls",
      };
      yield* web.signIn(yield* local.signInLink);
      yield* openAppTab(web, local, "Ledger", "Accounts");
      yield* web.act("see the accounts linked for this person", seeAccounts);
      expect(yield* web.checkpoint("linked")).toContain("Ada's account");
      holds(yield* saved(server));
      yield* callLedger(mcp, declaration.olderData);
      yield* web.act("open Activity", (page) => page.goto(`${local.origin}/activity`));
      yield* web.act("see the calls made after the update", seeCalls);
      expect(yield* web.checkpoint("activity")).toContain("note write Ledger");
      const first = yield* saved(server);
      yield* local.down;
      yield* local.up;
      unchanged(first, yield* saved(server));
    }),
  );

for (const declaration of onSelfHost)
  journey(declaration, ({ hosted, mcp, web }) =>
    Effect.gen(function* () {
      const base = `/api/organizations/${hosted.organization?.id ?? ""}`;
      const server: Server = {
        url: hosted.url,
        key: hosted.apiKey ?? Redacted.make(""),
        apps: `${base}/apps`,
        accounts: [`${base}/inventory`],
        clients: `${base}/oauth-clients`,
        calls: `${base}/tool-calls`,
      };
      const ledger = (yield* read(server, server.apps).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(App))),
      )).find((app) => app.name === "Ledger");
      yield* signInWithPassword(web, hosted);
      yield* web.act("see the apps", (page) => page.waitForURL(/\/org\/[^/]+\/apps$/u));
      yield* web.act("open Ledger's accounts", (page) =>
        page.goto(
          `${hosted.url}/org/${hosted.organization?.slug ?? ""}/apps/${ledger?.id ?? "missing"}?view=accounts`,
        ),
      );
      yield* web.act("see the accounts linked for this person", seeAccounts);
      expect(yield* web.checkpoint("linked")).toContain("Ada's account");
      holds(yield* saved(server));
      yield* callLedger(mcp, declaration.olderData);
      yield* hosted.callsRecorded({ id: ledger?.id ?? "missing", name: "Ledger" }, [
        "succeeded",
        "succeeded",
        "succeeded",
      ]);
      yield* web.act("open Activity", (page) =>
        page.goto(`${hosted.url}/org/${hosted.organization?.slug ?? ""}/activity`),
      );
      yield* web.act("see the calls made after the update", seeCalls);
      expect(yield* web.checkpoint("activity")).toContain("note write Ledger");
      const first = yield* saved(server);
      yield* hosted.restart;
      unchanged(first, yield* saved(server));
    }),
  );

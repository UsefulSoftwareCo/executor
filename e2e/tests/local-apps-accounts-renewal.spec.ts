import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { createHash } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { fakeOAuthService } from "../support/fake-oauth-service.ts";

const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

interface Mailbox {
  readonly name?: string;
  readonly scopes?: ReadonlyArray<string>;
  readonly discover?: string;
}

const renewalSource = (issuer: string, mailbox: Mailbox = {}) => `
import { Accounts, Provider } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Mailbox = Provider.oauth2({
  name: ${JSON.stringify(mailbox.name ?? "Fake mailbox")},
  discover: ${JSON.stringify(mailbox.discover ?? issuer)},
  scopes: ${JSON.stringify(mailbox.scopes ?? ["read"])},
  hosts: [${JSON.stringify(new URL(issuer).host)}]
})

export const accounts = Accounts.declare({ user: { mailbox: Mailbox } })

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
const fingerprint = (value: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).pipe(Effect.map((d) => hex(d).slice(0, 16)))

const Read = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optionalKey(Schema.Number),
  fingerprint: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String)
})
const ReadTool = Tool.make("read", { success: Read })
const FieldsTool = Tool.make("fields", { success: Schema.Struct({ names: Schema.Array(Schema.String), scope: Schema.NullOr(Schema.String) }) })
const Tools = Toolkit.make(ReadTool, FieldsTool)

const ToolsLive = Tools.toLayer(Effect.succeed({
  read: () =>
    Effect.gen(function*() {
      const account = yield* accounts.user.mailbox.mine
      const response = yield* account.http.get(${JSON.stringify(`${issuer}/data`)})
      const token = yield* account.accessToken
      return { ok: true, status: response.status, fingerprint: yield* fingerprint(Redacted.value(token)) }
    }).pipe(Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) }))),
  fields: () =>
    Effect.gen(function*() {
      const account = yield* accounts.user.mailbox.mine
      const fields = (yield* account.credential).fields
      return { names: Object.keys(fields).sort(), scope: fields.scope === undefined ? null : Redacted.value(fields.scope) }
    }).pipe(Effect.orDie)
}))

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "renewal-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

const manifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "renewal-probe",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Connection = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const Read = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.optionalKey(Schema.Number),
  fingerprint: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});
const Page = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(Schema.Struct({ needsReconnection: Schema.Boolean })),
    }),
  ),
});
const called = <A>(schema: Schema.Codec<A>) =>
  Schema.Struct({
    execution: Schema.Struct({ value: Schema.Struct({ value: schema }) }),
  });

const pages = "/dashboard/api/apps-host/apps";

const linkedMailbox = (
  renewals: "keeps" | "rotates",
  granted?: string,
  linked: { readonly name?: string; readonly mailbox?: Mailbox } = {},
) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient,
      evidence = yield* Evidence;
    const service = yield* fakeOAuthService;
    yield* service.renewals(renewals, 3600);
    if (granted !== undefined) yield* service.grants(granted);
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
      session.send(method, path, payload, headers);
    const post = (path: string, payload: unknown) => send("POST", path, payload);
    const deployed = yield* post("/v1/apps/deploy", {
      owner: "local",
      name: linked.name ?? "Renewal probe",
      files: [
        { path: "index.ts", content: renewalSource(service.origin, linked.mailbox) },
        manifest,
      ],
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    const { app } = yield* body(Deployed, deployed);
    yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
    const connection = yield* body(
      Connection,
      yield* post("/v1/account-connections", {
        owner: "local",
        target: { app: app.id, requirement: "mailbox", scope: "user" },
      }),
    );
    const started = yield* body(
      Started,
      yield* post("/v1/account-connections/oauth/start", {
        connection: connection.id,
        owner: "local",
        method: "oauth",
        redirectUri: `${target.metadata.origin}/api/oauth/callback`,
      }),
    );
    const completed = yield* post("/v1/account-connections/oauth/complete", {
      connection: connection.id,
      owner: "local",
      callbackUrl: yield* service.approve(started.authorizationUrl),
    });
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    const client = yield* mcp.connect(target.apiKey, "local-apps-accounts-renewal", {
      mode: "native",
    });
    const read = (label: string) =>
      Effect.gen(function* () {
        const result = yield* client.use(label, (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: { calls: { path: `tools[${JSON.stringify(app.slug)}].read`, input: {} } },
            },
            undefined,
            { signal },
          ),
        );
        yield* evidence.json(
          `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
          result.structuredContent,
        );
        return (yield* Schema.decodeUnknownEffect(called(Read))(result.structuredContent)).execution
          .value.value;
      });
    const needsReconnection = Effect.map(
      Effect.flatMap(send("GET", `${pages}/${app.id}/accounts`), (reply) => body(Page, reply)),
      (page) =>
        page.accounts
          .find((entry) => entry.name === "mailbox")
          ?.links.map((link) => link.needsReconnection),
    );
    const forgetLatest = Effect.flatMap(service.latestAccess, service.forget);
    const storedFields = Effect.gen(function* () {
      const result = yield* client.use(
        "The names of the stored account's fields",
        (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: {
                calls: { path: `tools[${JSON.stringify(app.slug)}].fields`, input: {} },
              },
            },
            undefined,
            { signal },
          ),
      );
      yield* evidence.json("stored-fields.json", result.structuredContent);
      return (yield* Schema.decodeUnknownEffect(
        called(
          Schema.Struct({
            names: Schema.Array(Schema.String),
            scope: Schema.NullOr(Schema.String),
          }),
        ),
      )(result.structuredContent)).execution.value.value;
    });
    const redeploy = (mailbox: Mailbox) =>
      Effect.map(
        post("/v1/apps/deploy", {
          owner: "local",
          app: app.id,
          files: [{ path: "index.ts", content: renewalSource(service.origin, mailbox) }, manifest],
        }),
        (reply) => ({ status: reply.status, body: reply.body }),
      );
    return {
      service,
      read,
      needsReconnection,
      forgetLatest,
      storedFields,
      redeploy,
      evidence,
    };
  });

const beyondTheRejectionWindow = Effect.sleep("31 seconds");

layer(TestLive, { excludeTestServices: true })("Local app account renewal", (it) => {
  it.effect(
    scenarios.localAppsAccountsOutgrownLinks.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const cases = [
            {
              label: "asks for a scope the service granted in Google's form",
              granted: "read write",
              now: { scopes: ["read", "write"] },
              needs: false,
            },
            {
              label: "asks for a scope the service granted in Slack's and GitHub's form",
              granted: "read,write",
              now: { scopes: ["read", "write"] },
              needs: false,
            },
            {
              label: "asks for a scope the link was neither granted nor asked for",
              granted: "read",
              now: { scopes: ["read", "write"] },
              needs: true,
            },
            {
              label: "asks for a new scope where the service answered no grant",
              granted: undefined,
              now: { scopes: ["read", "write"] },
              needs: true,
            },
            {
              label: "asks for less",
              granted: "read write",
              was: { scopes: ["read", "write"] },
              now: { scopes: ["read"] },
              needs: false,
            },
            {
              label: "renames the provider",
              granted: "read",
              now: { name: "Renamed mailbox" },
              needs: false,
            },
            {
              label: "signs in somewhere else",
              granted: "read",
              now: { discover: "http://127.0.0.1:9" },
              needs: true,
            },
          ] as const;
          const seen: Array<unknown> = [];
          for (const [index, entry] of cases.entries()) {
            const { read, needsReconnection, redeploy } = yield* linkedMailbox(
              "keeps",
              entry.granted,
              { name: `Outgrown ${index}`, ...("was" in entry ? { mailbox: entry.was } : {}) },
            );
            expect(yield* read(`${entry.label}: a read before the deploy`)).toMatchObject({
              ok: true,
            });
            const deployed = yield* redeploy(entry.now);
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const answer = {
              label: entry.label,
              needsReconnection: (
                deployed.body as {
                  readonly accountChanges?: { readonly needsReconnection?: unknown };
                }
              ).accountChanges?.needsReconnection,
              page: yield* needsReconnection,
              call: yield* read(`${entry.label}: a read after the deploy`),
            };
            seen.push(answer);
            expect(answer, entry.label).toMatchObject({
              needsReconnection: entry.needs ? ["mailbox (user)"] : [],
              page: [entry.needs],
              call: entry.needs ? { ok: false, error: "NeedsReconnection" } : { ok: true },
            });
          }
          yield* (yield* Evidence).json("outgrown-links.json", seen);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(scenarios.localAppsAccountsGrantKept.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { read, storedFields } = yield* linkedMailbox("keeps", "read write extra");
        expect(yield* read("A read with the linked token")).toMatchObject({ ok: true });
        expect(
          yield* storedFields,
          'the service answered scope "read write extra", and the stored account keeps it beside its access token',
        ).toEqual({ names: ["access_token", "scope", "token_type"], scope: "read write extra" });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsAccountsRenewalKeepsGrant.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { service, read, needsReconnection, forgetLatest, evidence } =
          yield* linkedMailbox("keeps");
        expect(yield* read("A read with the first token")).toEqual({
          ok: true,
          status: 200,
          fingerprint: fingerprint("fake-access-1"),
        });

        yield* forgetLatest;
        expect(yield* read("A read after the service forgot the token")).toEqual({
          ok: true,
          status: 200,
          fingerprint: fingerprint("fake-access-2"),
        });
        expect(yield* service.presentedRefreshTokens).toEqual(["fake-refresh-1"]);
        expect(yield* needsReconnection).toEqual([false]);

        yield* beyondTheRejectionWindow;
        yield* forgetLatest;
        expect(yield* read("A read after the renewed token was forgotten later")).toEqual({
          ok: true,
          status: 200,
          fingerprint: fingerprint("fake-access-3"),
        });
        expect(
          yield* service.presentedRefreshTokens,
          "a renewal that sends no refresh token keeps the old one",
        ).toEqual(["fake-refresh-1", "fake-refresh-1"]);
        expect(yield* needsReconnection).toEqual([false]);
        const calls = yield* service.dataCalls;
        yield* evidence.json("data-calls.json", calls);
        expect(calls.map((call) => `${call.token} ${call.status}`)).toEqual([
          "fake-access-1 200",
          "fake-access-1 401",
          "fake-access-2 200",
          "fake-access-2 401",
          "fake-access-3 200",
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsAccountsRenewalRotatesThenRefused.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { service, read, needsReconnection, forgetLatest, evidence } =
          yield* linkedMailbox("rotates");
        expect(yield* read("A read with the first token")).toMatchObject({ ok: true, status: 200 });
        yield* forgetLatest;
        expect(yield* read("A read after a renewal that rotates the refresh token")).toEqual({
          ok: true,
          status: 200,
          fingerprint: fingerprint("fake-access-2"),
        });
        expect(yield* needsReconnection).toEqual([false]);

        yield* beyondTheRejectionWindow;
        yield* service.renewals("refused", 3600);
        yield* forgetLatest;
        expect(yield* read("A read once the service refuses the grant")).toEqual({
          ok: false,
          error: "NeedsReconnection",
        });
        expect(
          yield* service.presentedRefreshTokens,
          "the rotated refresh token replaced the first",
        ).toEqual(["fake-refresh-1", "fake-refresh-2"]);
        expect(yield* needsReconnection).toEqual([true]);
        yield* evidence.json("data-calls.json", yield* service.dataCalls);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});

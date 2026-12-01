import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body, type Session } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Access = Schema.Struct({ revision: Schema.String });
const SignedIn = Schema.Struct({ user: Schema.Struct({ id: Schema.String }) });
const Call = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  name: Schema.NullOr(Schema.String),
  caller: Schema.NullOr(Schema.String),
  trace: Schema.NullOr(Schema.String),
  outcome: Schema.String,
});
const Calls = Schema.Struct({ calls: Schema.Array(Call) });
const NotMeasured = Schema.Struct({
  health: Schema.Struct({
    usage: Schema.Struct({
      measured: Schema.Literal(false),
      cpuMs: Schema.Null,
      wallMs: Schema.Null,
      note: Schema.String,
    }),
  }),
  calls: Schema.Array(
    Schema.Struct({
      usage: Schema.Struct({ cpuMs: Schema.Null, wallMs: Schema.Null, note: Schema.String }),
    }),
  ),
});
const Runs = Schema.Struct({
  runs: Schema.Array(Schema.Unknown),
  health: Schema.Struct({ failedRecordWrites: Schema.Number }),
});
const Denied = Schema.Struct({ _tag: Schema.Literal("RecordsAccessDenied") });

const recordedApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "recorded",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Session } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Who = Tool.make("who", { description: "Who is calling", success: Schema.String, failure: Session.NoSession })
const Tools = Toolkit.make(Who)
const ToolsLive = Tools.toLayer({ who: () => Effect.map(Session.current, (session) => session.user.id) })

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "recorded", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
  },
];

layer(HostedLive, { excludeTestServices: true })("Self-host app records", (it) => {
  it.effect(scenarios.selfHostAppsRecordsReaders.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const cleanups: Array<Effect.Effect<unknown, unknown>> = [];
        yield* Effect.addFinalizer(() =>
          Effect.forEach(cleanups.reverse(), (cleanup) => Effect.ignore(cleanup), {
            discard: true,
          }),
        );
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Recorded ${randomUUID().slice(0, 8)}`,
          files: recordedApp,
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(Deployed, deployed);
        cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`));
        const accessPath = `${prefix}/apps/${app.id}/access`;
        const access = yield* body(Access, yield* api.request(actors.owner, "GET", accessPath));
        const shared = yield* api.request(actors.owner, "PATCH", accessPath, {
          revision: access.revision,
          audience: { kind: "everyone" },
        });
        expect(shared.status, JSON.stringify(shared.body)).toBe(200);

        const userOf = (actor: Session) =>
          Effect.map(
            Effect.flatMap(api.request(actor, "GET", "/api/auth/get-session"), (response) =>
              body(SignedIn, response),
            ),
            (signedIn) => signedIn.user.id,
          );
        const callWho = (actor: Session, label: string) =>
          Effect.gen(function* () {
            const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
              name: `Self-host records ${label}`,
            });
            expect(issued.status, JSON.stringify(issued.body)).toBe(200);
            const key = yield* body(Token, issued);
            cleanups.push(
              api.request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id }),
            );
            const client = yield* mcp.connect(key.key, `self-host-apps-records-${label}`, {
              organization: actors.organization.id,
              mode: "model",
            });
            const send = (name: string, args: unknown) =>
              client.use(`${label}: ${name}`, (client, signal) =>
                client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                  signal,
                }),
              );
            let result = yield* send("call", {
              calls: { path: `tools[${JSON.stringify(app.slug)}].who`, input: {} },
            });
            const pending = Schema.decodeUnknownOption(
              Schema.Struct({
                status: Schema.Literal("approval-required"),
                requestId: Schema.String,
              }),
            )(result.structuredContent);
            if (pending._tag === "Some")
              result = yield* send("resume", {
                requestId: pending.value.requestId,
                response: { action: "accept", content: {} },
              });
            yield* evidence.json(`${label}-who.json`, result.structuredContent);
          });

        const owner = yield* userOf(actors.owner);
        const member = yield* userOf(actors.member);
        yield* callWho(actors.owner, "owner");
        yield* callWho(actors.member, "member");

        const read = <A>(
          actor: Session,
          schema: Schema.Codec<A>,
          method: "GET" | "POST",
          path: string,
          payload?: unknown,
        ) =>
          Effect.flatMap(
            api.request(actor, method, `${prefix}/apps/${app.id}${path}`, payload),
            (response) => body(schema, response),
          );
        const status = (actor: Session, method: "GET" | "POST", path: string, payload?: unknown) =>
          Effect.map(
            api.request(actor, method, `${prefix}/apps/${app.id}${path}`, payload),
            (response) => response.status,
          );

        const everything = yield* read(actors.owner, Calls, "GET", "/records/calls?kind=tool");
        yield* evidence.json("owner-calls.json", everything);
        const usage = yield* read(actors.owner, NotMeasured, "GET", "/records/calls?kind=tool");
        expect(
          [usage.health.usage.note, ...usage.calls.map((row) => row.usage.note)],
          "self-host does not measure an app's CPU: every figure is null and says so, never zero",
        ).toEqual(
          Array(usage.calls.length + 1).fill(
            "Not measured on this host: only Executor Cloud reports an app's CPU and wall time.",
          ),
        );
        expect(new Set(everything.calls.map((row) => row.caller))).toEqual(
          new Set([owner, member]),
        );
        const ownerCall = everything.calls.find(
          (row) => row.caller === owner && row.outcome === "ok",
        );
        const memberCall = everything.calls.find(
          (row) => row.caller === member && row.outcome === "ok",
        );
        expect(ownerCall?.trace).toMatch(/^[0-9a-f]{32}$/u);
        expect(memberCall?.trace).toMatch(/^[0-9a-f]{32}$/u);
        expect(
          yield* status(actors.owner, "POST", "/records/query", {
            sql: "SELECT count(*) FROM records_invocations",
          }),
        ).toBe(200);

        const own = yield* read(actors.member, Calls, "GET", "/records/calls?kind=tool");
        yield* evidence.json("member-calls.json", own);
        expect(own.calls.length).toBeGreaterThan(0);
        expect(own.calls.every((row) => row.caller === member)).toBe(true);
        const asked = yield* read(
          actors.member,
          Calls,
          "GET",
          `/records/calls?caller=${encodeURIComponent(owner)}`,
        );
        expect(asked.calls.every((row) => row.caller === member)).toBe(true);
        expect(yield* status(actors.member, "GET", `/records/traces/${ownerCall?.trace}`)).toBe(
          404,
        );
        expect(yield* status(actors.member, "GET", `/records/traces/${memberCall?.trace}`)).toBe(
          200,
        );
        expect((yield* read(actors.member, Runs, "GET", "/runs")).health.failedRecordWrites).toBe(
          0,
        );
        for (const [path, payload] of [
          ["/records/query", { sql: "SELECT count(*) FROM records_invocations" }],
          ["/database/query", { sql: "SELECT 1" }],
        ] as const) {
          const refused = yield* api.request(
            actors.member,
            "POST",
            `${prefix}/apps/${app.id}${path}`,
            payload,
          );
          expect(refused.status).toBe(403);
          yield* body(Denied, refused);
        }
        expect(yield* status(actors.member, "POST", "/jobs/nightly/run")).toBe(403);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});

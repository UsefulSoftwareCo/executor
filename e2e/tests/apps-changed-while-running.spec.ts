import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import {
  changeCases,
  changedWorkflowApp,
  firstSleepMs,
  longerSleepMs,
  migratedApp,
} from "../support/changed-while-running-apps.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Version = Schema.Union([
  Schema.Struct({ activeVersion: Schema.String }),
  Schema.Struct({ app: Schema.Struct({ activeVersion: Schema.String }) }),
]);
const Rows = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Unknown)),
});
const Execution = Schema.Struct({
  execution: Schema.Struct({ ok: Schema.Boolean, value: Schema.optional(Schema.Unknown) }),
});
const State = Schema.Struct({
  ok: Schema.Literal(true),
  value: Schema.Struct({ state: Schema.String, value: Schema.NullOr(Schema.String) }),
});

const setup = Effect.gen(function* () {
  const host = yield* selfHostAppsHostSetup;
  const { api, actors, prefix } = host;
  const mcp = yield* McpClient;
  const evidence = yield* Evidence;
  const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
    name: "Changed while running",
  });
  expect(issued.status, JSON.stringify(issued.body)).toBe(200);
  const key = yield* body(
    Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String }),
    issued,
  );
  yield* Effect.addFinalizer(() =>
    api
      .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
      .pipe(Effect.ignore),
  );
  const client = yield* mcp.connect(key.key, "changed-while-running", {
    organization: actors.organization.id,
    mode: "automatic",
  });
  const call = (slug: string, tool: string, input: unknown) =>
    Effect.flatMap(
      client.use(`${tool} ${JSON.stringify(input)}`, (client, signal) =>
        client.callTool(
          {
            name: "call",
            arguments: { calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input } },
          },
          undefined,
          { signal },
        ),
      ),
      (result) =>
        Effect.map(
          Schema.decodeUnknownEffect(Execution)(result.structuredContent),
          (answer) => answer.execution,
        ),
    );
  const deployed = (response: { status: number; body: unknown }) =>
    Effect.gen(function* () {
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const answer = yield* body(Version, response);
      return "app" in answer ? answer.app.activeVersion : answer.activeVersion;
    });
  const query = (app: string, sql: string) =>
    Effect.flatMap(
      api.request(actors.owner, "POST", `${prefix}/apps/${app}/records/query`, { sql }),
      (response) =>
        Effect.map(body(Rows, response), (answer) =>
          answer.rows.map((row) =>
            Object.fromEntries(answer.columns.map((column, i) => [column, row[i]])),
          ),
        ),
    ).pipe(Effect.catch((error) => Effect.succeed([{ unreadable: String(error) }])));
  return { ...host, evidence, call, deployed, query };
});

layer(HostedLive, { excludeTestServices: true })("An app changed while its work runs", (it) => {
  it.effect(
    scenarios.selfHostAppsWorkflowChangedAsleep.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, evidence, call, deployed, query } = yield* setup;
          const app = yield* deploy(
            actors.owner,
            `Changed workflow ${randomUUID().slice(0, 8)}`,
            changedWorkflowApp(1),
          );
          const startedAt = Date.now();
          for (const change of changeCases) {
            const started = yield* call(app.slug, "start", { change });
            expect(started.ok, JSON.stringify(started)).toBe(true);
          }
          yield* Effect.sleep("3 seconds");
          const marksBefore = yield* call(app.slug, "marks", {});
          const second = yield* deployed(
            yield* api.request(actors.owner, "POST", `${prefix}/apps/${app.id}/deploy`, {
              files: changedWorkflowApp(2),
            }),
          );
          const deployedAt = Date.now();
          expect(deployedAt - startedAt, "the deploy lands while every run sleeps").toBeLessThan(
            firstSleepMs,
          );

          const states: Record<
            string,
            Array<{ at: number; state: string; value: string | null }>
          > = {};
          const deadline = startedAt + longerSleepMs + 40_000;
          const open = new Set<string>(changeCases);
          while (open.size > 0 && Date.now() < deadline) {
            for (const change of open) {
              const answer = yield* call(app.slug, "state", { change });
              const decoded = Schema.decodeUnknownOption(State)(answer.value);
              const state =
                decoded._tag === "Some"
                  ? decoded.value.value
                  : { state: "unreadable", value: JSON.stringify(answer) };
              const seen = (states[change] ??= []);
              if (seen.at(-1)?.state !== state.state || seen.at(-1)?.value !== state.value)
                seen.push({ at: Date.now() - startedAt, ...state });
              if (state.state === "completed" || state.state === "failed") open.delete(change);
            }
            yield* Effect.sleep("3 seconds");
          }
          const marksAfter = yield* call(app.slug, "marks", {});
          const runs = yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/runs`);
          const invocations = yield* query(
            app.id,
            "SELECT kind, name, via, version, started_at, duration_ms, outcome, error_tag, error_message FROM records_invocations ORDER BY started_at",
          );
          yield* evidence.json("workflow-changed-asleep.json", {
            startedAt,
            deployedAtMs: deployedAt - startedAt,
            second,
            marksBefore,
            marksAfter,
            states,
            stillOpen: [...open],
            runs: runs.body,
            invocations,
          });
          expect(Object.keys(states).sort()).toEqual([...changeCases].sort());
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );

  it.effect(
    scenarios.selfHostAppsRollbackAfterMigration.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, evidence, call, deployed, query } = yield* setup;
          const steps: Array<{ step: string; answer: unknown }> = [];
          const note = (step: string, answer: unknown) => {
            steps.push({ step, answer });
            return answer;
          };
          const created = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `Rolled back ${randomUUID().slice(0, 8)}`,
            files: migratedApp(1),
          });
          const first = yield* deployed(created);
          const app = yield* body(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
            created,
          );
          const path = `${prefix}/apps/${app.id}`;
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", path).pipe(Effect.ignore),
          );
          note("v1 add", yield* call(app.slug, "add", { label: "one" }));
          const second = yield* deployed(
            yield* api.request(actors.owner, "POST", `${path}/deploy`, { files: migratedApp(2) }),
          );
          note("v2 add", yield* call(app.slug, "add", { label: "two" }));
          note("v2 list", yield* call(app.slug, "list", {}));
          note("v2 schema", yield* call(app.slug, "schema", {}));

          const back = yield* api.request(actors.owner, "POST", `${path}/activate`, {
            version: first,
            expectedVersion: second,
          });
          note("activate v1", { status: back.status, body: back.body });
          if (back.status === 200) {
            note("v1 again list", yield* call(app.slug, "list", {}));
            note("v1 again add", yield* call(app.slug, "add", { label: "three" }));
            note("v1 again schema", yield* call(app.slug, "schema", {}));
          }
          const forward = yield* api.request(actors.owner, "POST", `${path}/activate`, {
            version: second,
            expectedVersion: back.status === 200 ? first : second,
          });
          note("activate v2 again", { status: forward.status, body: forward.body });
          const redeployV1 = yield* api.request(actors.owner, "POST", `${path}/deploy`, {
            files: migratedApp(1),
          });
          note("redeploy v1 source", { status: redeployV1.status, body: redeployV1.body });
          expect(redeployV1.status, JSON.stringify(redeployV1.body)).toBe(200);
          expect((redeployV1.body as { warnings?: unknown }).warnings).toContainEqual({
            code: "UnknownMigrations",
            message:
              "This source lacks migrations this app's database has already run: 0002_tags, 0003_title. The database keeps the newer schema, so code written for the older one will fail. Keep every applied migration in the source.",
          });
          note("v1 redeployed list", yield* call(app.slug, "list", {}));
          note("v1 redeployed add", yield* call(app.slug, "add", { label: "four" }));
          note("v1 redeployed schema", yield* call(app.slug, "schema", {}));
          const redeployV2 = yield* api.request(actors.owner, "POST", `${path}/deploy`, {
            files: migratedApp(2),
          });
          note("redeploy v2 source", { status: redeployV2.status, body: redeployV2.body });
          expect(
            (redeployV2.body as { warnings?: ReadonlyArray<{ code: string }> }).warnings ?? [],
          ).not.toContainEqual(expect.objectContaining({ code: "UnknownMigrations" }));
          note("v2 redeployed list", yield* call(app.slug, "list", {}));
          note("v2 redeployed schema", yield* call(app.slug, "schema", {}));
          const invocations = yield* query(
            app.id,
            "SELECT kind, name, via, version, started_at, duration_ms, outcome, error_tag, error_message FROM records_invocations ORDER BY started_at",
          );
          const versions = yield* api.request(actors.owner, "GET", `${path}/versions`);
          yield* evidence.json("rollback-after-migration.json", {
            first,
            second,
            steps,
            invocations,
            versions: { status: versions.status, body: versions.body },
          });
          expect(steps.map((entry) => entry.step)).toContain("v2 redeployed schema");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});

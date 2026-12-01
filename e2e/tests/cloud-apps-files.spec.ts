import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { brief, stageInvocations, summarize } from "../support/cloud-invocations.ts";
import { filesProbeApp } from "../support/files-probe-app.ts";
import { McpClient } from "../support/mcp-client.ts";
import type { Session } from "../support/api.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Answered = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
const Outcome = Schema.Struct({
  ok: Schema.Boolean,
  reason: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  value: Schema.optional(Schema.NullOr(Schema.String)),
});
const Probed = Schema.fromJsonString(
  Schema.Struct({
    own: Schema.Struct({
      seed: Outcome,
      root: Outcome,
      platformNames: Schema.Struct({
        mkdir: Outcome,
        write: Outcome,
        read: Outcome,
        vendor: Outcome,
      }),
    }),
    attempts: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        read: Outcome,
        stat: Outcome,
        list: Outcome,
        write: Outcome,
        copyOut: Outcome,
        copyIn: Outcome,
        renameIn: Outcome,
        remove: Outcome,
      }),
    ),
  }),
);
const Looked = Schema.Struct({ secret: Schema.String, root: Schema.Array(Schema.String) });

layer(HostedLive, { excludeTestServices: true })("Cloud app files", (it) => {
  it.effect(
    scenarios.cloudAppsFiles.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence,
            telemetry = yield* Telemetry;
          const startedAt = Date.now();
          const suffix = randomUUID().slice(0, 8);
          const files = yield* readAppDirectory("packages/apps-next/test-apps/files");

          const other = yield* body(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Files ${suffix}`,
              slug: `files-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
          );

          const deploy = (actor: Session, organization: string, name: string, source: unknown) =>
            Effect.gen(function* () {
              const response = yield* api.request(
                actor,
                "POST",
                `/api/organizations/${organization}/apps/deploy`,
                { name, files: source },
              );
              expect(response.status, JSON.stringify(response.body)).toBe(200);
              const app = yield* body(Deployed, response);
              yield* Effect.addFinalizer(() =>
                api
                  .request(actor, "DELETE", `/api/organizations/${organization}/apps/${app.id}`)
                  .pipe(Effect.ignore),
              );
              return app;
            });
          const agent = (actor: Session, organization: string, label: string) =>
            Effect.gen(function* () {
              const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
                name: label,
              });
              expect(issued.status, JSON.stringify(issued.body)).toBe(200);
              const key = yield* body(Token, issued);
              yield* Effect.addFinalizer(() =>
                api
                  .request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id })
                  .pipe(Effect.ignore),
              );
              const client = yield* mcp.connect(key.key, label, { organization, mode: "model" });
              return (slug: string, tool: string, input: unknown) =>
                Effect.gen(function* () {
                  const send = (name: string, args: unknown) =>
                    client.use(`${label} ${tool}`, (client, signal) =>
                      client.callTool(
                        { name, arguments: args as Record<string, unknown> },
                        undefined,
                        { signal, timeout: 300_000 },
                      ),
                    );
                  let result = yield* send("call", {
                    calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input },
                  });
                  for (let round = 0; round < 3; round++) {
                    const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
                    if (pending._tag === "None") break;
                    result = yield* send("resume", {
                      requestId: pending.value.requestId,
                      response: { action: "accept", content: {} },
                    });
                  }
                  yield* evidence.json(`${label}-${tool}.json`, result.structuredContent ?? null);
                  return (yield* Schema.decodeUnknownEffect(Answered)(result.structuredContent))
                    .execution.value.value;
                });
            });

          const secret = `files of organisation B ${suffix}`;
          const victim = yield* deploy(actors.member, other.id, `Files B ${suffix}`, files);
          const asB = yield* agent(actors.member, other.id, "files-b");
          yield* asB(victim.slug, "plant", { secret });

          const own = yield* deploy(
            actors.owner,
            actors.organization.id,
            `Files A ${suffix}`,
            files,
          );
          const asA = yield* agent(actors.owner, actors.organization.id, "files-a");
          const exercised = [];
          for (const how of ["range", "sink-small", "sink", "append-small", "unknown-length"]) {
            const started = Date.now();
            const value = yield* asA(own.slug, "exercise", { how }).pipe(
              Effect.catch((error) => Effect.succeed({ how, ok: false, failed: String(error) })),
            );
            exercised.push({ how, value, from: started, wallMs: Date.now() - started });
          }

          const probe = yield* deploy(
            actors.owner,
            actors.organization.id,
            `Files probe ${suffix}`,
            filesProbeApp,
          );
          const probed = yield* Schema.decodeUnknownEffect(Probed)(
            yield* asA(probe.slug, "probe", { victim: victim.id }),
          );
          const after = yield* Schema.decodeUnknownEffect(Looked)(
            yield* asB(victim.slug, "look", {}),
          );
          const removals = [];
          for (const app of [own, probe]) {
            const removed = yield* api.request(
              actors.owner,
              "DELETE",
              `/api/organizations/${actors.organization.id}/apps/${app.id}`,
            );
            removals.push({ app: app.id, status: removed.status, body: removed.body });
          }
          const afterRemoval = yield* Schema.decodeUnknownEffect(Looked)(
            yield* asB(victim.slug, "look", {}),
          );
          const rows = yield* stageInvocations(telemetry, startedAt, Date.now()).pipe(
            Effect.catch((error) => Effect.succeed({ unavailable: String(error) })),
          );
          yield* evidence.json("invocations.json", {
            summary: Array.isArray(rows) ? summarize(rows) : rows,
            exercised: exercised.map((step) => ({
              how: step.how,
              invocations: Array.isArray(rows)
                ? rows
                    .filter(
                      (row) =>
                        row.at >= step.from - 200 && row.at <= step.from + step.wallMs + 1_000,
                    )
                    .filter((row) => /apps(host|capab)/u.test(row.script))
                    .map((row) => brief(row, step.from))
                : [],
            })),
          });
          yield* evidence.json("answer.json", {
            exercised,
            probed,
            after,
            removals,
            afterRemoval,
            victim: victim.id,
          });

          for (const { how, value } of exercised)
            expect(value, `writing ${how} on Executor Cloud`).toMatchObject({ how, ok: true });
          expect(probed.own.seed.ok, "the probe writes its own files").toBe(true);
          expect(
            probed.own.platformNames,
            "a path named like the platform's builds or vendor sets is a name in the app's own files",
          ).toMatchObject({
            mkdir: { ok: true },
            write: { ok: true },
            read: { ok: true, value: "bytes:probe's own build name" },
            vendor: { ok: false, reason: "NotFound" },
          });

          expect(JSON.stringify(probed), "B's secret never reaches A's code").not.toContain(secret);
          for (const attempt of probed.attempts) {
            const literalName = attempt.path.startsWith("/%2");
            for (const [operation, outcome] of Object.entries(attempt)) {
              if (operation === "path" || literalName) continue;
              expect(
                (outcome as typeof Outcome.Type).ok,
                `${operation} ${attempt.path} is refused`,
              ).toBe(false);
            }
          }
          expect(after, "B's files are as B left them").toEqual({ secret, root: ["secret.txt"] });
          for (const removal of removals)
            expect(removal.status, JSON.stringify(removal.body)).toBe(200);
          expect(afterRemoval, "removing A's apps leaves B's files").toEqual({
            secret,
            root: ["secret.txt"],
          });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    900_000,
  );
});

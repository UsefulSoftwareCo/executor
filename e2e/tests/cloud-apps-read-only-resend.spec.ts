import { expect, layer } from "@effect/vitest";
import { Duration, Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { cpuBurnApp } from "../support/cpu-burn-app.ts";

const rounds = 3;
const burnRounds = 100_000_000;

const Token = Schema.Struct({ id: Schema.String, key: Schema.RedactedFromValue(Schema.String) });
const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Recorded = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      outcome: Schema.String,
      via: Schema.NullOr(Schema.String),
      startedAt: Schema.String,
      error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
    }),
  ),
});

const failureOf = (structured: unknown): string | null => {
  const execution = (structured as { readonly execution?: unknown } | undefined)?.execution as
    | { readonly ok?: boolean; readonly value?: unknown; readonly error?: unknown }
    | undefined;
  if (execution === undefined) return `no execution: ${JSON.stringify(structured).slice(0, 400)}`;
  if (execution.ok !== true) return JSON.stringify(execution.error ?? execution).slice(0, 600);
  const value = execution.value as
    | { readonly ok?: boolean; readonly error?: { readonly message?: string } }
    | undefined;
  if (value?.ok === true) return null;
  return (value?.error?.message ?? JSON.stringify(value)).slice(0, 600);
};

layer(HostedLive, { excludeTestServices: true })("Cloud read-only resend", (it) => {
  it.effect(
    scenarios.cloudAppsReadOnlyResend.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const organization = actors.organization.id;
          const prefix = `/api/organizations/${organization}`;
          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "Cloud read-only resend",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Token, issued);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
              .pipe(Effect.ignore),
          );
          const client = yield* mcp.connect(key.key, "cloud-apps-read-only-resend", {
            organization,
            mode: "model",
          });
          const burn = (step: string, slug: string) =>
            client
              .use(step, (client, signal) =>
                client.callTool(
                  {
                    name: "call",
                    arguments: {
                      calls: {
                        path: `tools[${JSON.stringify(slug)}].burn`,
                        input: { rounds: burnRounds },
                      },
                    },
                  },
                  undefined,
                  { signal },
                ),
              )
              .pipe(
                Effect.map((result) => failureOf(result.structuredContent)),
                Effect.catch((error) => Effect.succeed(`client: ${String(error)}`)),
              );

          const results: Array<{
            readonly round: number;
            readonly deploy: number;
            readonly first: string | null;
            readonly second: string | null;
            readonly rows: ReadonlyArray<{
              readonly outcome: string;
              readonly via: string | null;
              readonly startedAt: string;
              readonly error: { readonly tag: string | null } | null;
            }>;
          }> = [];
          for (let round = 1; round <= rounds; round++) {
            const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
              name: `Resend ${round} ${randomUUID().slice(0, 6)}`,
              files: cpuBurnApp,
            });
            if (deployed.status !== 200) {
              results.push({
                round,
                deploy: deployed.status,
                first: null,
                second: null,
                rows: [],
              });
              continue;
            }
            const app = yield* body(Deployed, deployed);
            const first = yield* burn(`Round ${round}: the first call`, app.slug);
            yield* Effect.sleep(Duration.seconds(1));
            const second = yield* burn(`Round ${round}: a second call a second later`, app.slug);
            yield* Effect.sleep(Duration.seconds(4));
            const rows = yield* api
              .request(
                actors.owner,
                "GET",
                `${prefix}/apps/${app.id}/records/calls?kind=tool&limit=20`,
              )
              .pipe(Effect.flatMap((response) => body(Recorded, response)));
            results.push({ round, deploy: 200, first, second, rows: rows.calls });
            yield* api
              .request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)
              .pipe(Effect.ignore);
          }
          yield* evidence.json("read-only-resend.json", results);

          expect(
            results.filter((result) => result.deploy !== 200).map((result) => result.round),
            "every round's fresh app deploys",
          ).toEqual([]);
          expect(
            results.flatMap((result) =>
              [result.first, result.second]
                .filter((failure) => failure !== null)
                .map((failure) => `round ${result.round}: ${failure}`),
            ),
            "no answer of a read-only call is lost: a reset copy's answer is sent once more",
          ).toEqual([]);
          expect(
            results.flatMap((result) =>
              result.rows
                .filter((row) => row.outcome === "running")
                .map(() => `round ${result.round}`),
            ),
            "no call row is left running after its call",
          ).toEqual([]);
          for (const result of results) {
            const inOrder = [...result.rows].sort(
              (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
            );
            expect(
              inOrder.map((row) => [row.outcome, row.via, row.error?.tag ?? null]),
              `round ${result.round}: the first call's answer was lost and the call was sent again once, as its own row; the second call answered once`,
            ).toEqual([
              ["undelivered", "call", "AnswerNotDelivered"],
              ["ok", "resent:call", null],
              ["ok", "call", null],
            ]);
          }
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    3_600_000,
  );
});

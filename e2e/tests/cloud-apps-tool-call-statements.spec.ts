import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { newFormatPing, todaysFormatPing } from "../support/call-time-apps.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { measured } from "../support/statements.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });

layer(HostedLive, { excludeTestServices: true })("Cloud tool call statements", (it) => {
  it.effect(
    scenarios.cloudAppsToolCallStatements.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "Cloud statements",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Token, issued);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
              .pipe(Effect.ignore),
          );
          const client = yield* mcp.connect(key.key, "cloud-apps-tool-call-statements", {
            organization: actors.organization.id,
            mode: "model",
          });
          const deploy = (format: string, files: ReadonlyArray<unknown>) =>
            Effect.gen(function* () {
              const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
                name: `Statements ${format} ${randomUUID().slice(0, 8)}`,
                files,
              });
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
              const app = yield* body(Deployed, deployed);
              yield* Effect.addFinalizer(() =>
                api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
              );
              return app;
            });
          const today = yield* deploy("today", todaysFormatPing("today"));
          const app = yield* deploy("new", newFormatPing("v0"));
          const path = (slug: string) => `tools[${JSON.stringify(slug)}].ping`;
          const summary = (measure: Effect.Success<ReturnType<typeof measured>>) => ({
            count: measure.count,
            readTwice: measure.readTwice,
            statements: measure.statements,
          });
          const answered = (measure: { readonly result: unknown }, answer: string, label: string) =>
            expect(JSON.stringify(measure.result), label).toContain(answer);
          const firstRequest = yield* measured(
            client,
            "The first new-format call after its deploy, its whole request",
            path(app.slug),
            "request",
          );
          answered(firstRequest, "pong v0", "the first new-format call");
          const rounds = (label: string, slug: string, answer: string) =>
            Effect.forEach([1, 2, 3], (round) =>
              Effect.gen(function* () {
                const inside = yield* measured(
                  client,
                  `${label} ${round}: inside the call`,
                  path(slug),
                );
                answered(inside, answer, label);
                const request = yield* measured(
                  client,
                  `${label} ${round}: the whole request`,
                  path(slug),
                  "request",
                );
                answered(request, answer, label);
                return { inside: summary(inside), request: summary(request) };
              }),
            );
          const newFormat = yield* rounds("A warm new-format call", app.slug, "pong v0");
          const todays = yield* rounds("A warm today's-format call", today.slug, "pong today");
          yield* evidence.json("cloud-statements.json", {
            firstRequest: summary(firstRequest),
            newFormat,
            todays,
          });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});

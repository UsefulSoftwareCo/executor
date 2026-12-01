import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { Api } from "../support/api.ts";
import { newFormatPing, todaysFormatPing } from "../support/call-time-apps.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { measured } from "../support/statements.ts";
import { scenarios } from "../test-plan.ts";

layer(TestLive, { excludeTestServices: true })("Local tool call statements", (it) => {
  it.effect(scenarios.localAppsToolCallStatements.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const suffix = randomUUID().slice(0, 8);
        const deploy = (name: string, files: ReadonlyArray<unknown>) =>
          Effect.gen(function* () {
            const deployed = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const app = (deployed.body as { app: { id: string; slug: string } }).app;
            yield* Effect.addFinalizer(() =>
              session
                .send("DELETE", `/v1/apps/${app.id}?owner=local`, undefined, headers)
                .pipe(Effect.ignore),
            );
            return app;
          });
        const today = yield* deploy(`Statements today ${suffix}`, todaysFormatPing("today"));
        const app = yield* deploy(`Statements new ${suffix}`, newFormatPing("v0"));
        const client = yield* mcp.connect(target.apiKey, `local-statements-${suffix}`, {
          mode: "model",
        });
        const path = (slug: string) => `tools[${JSON.stringify(slug)}].ping`;
        const both = (label: string, slug: string, answer: string) =>
          Effect.gen(function* () {
            const call = yield* measured(client, `${label}: inside the call`, path(slug));
            expect(JSON.stringify(call.result), label).toContain(answer);
            const request = yield* measured(
              client,
              `${label}: the whole request`,
              path(slug),
              "request",
            );
            expect(JSON.stringify(request.result), label).toContain(answer);
            return {
              inside: { count: call.count, statements: call.statements, readTwice: call.readTwice },
              request: { count: request.count, statements: request.statements },
            };
          });
        const newFormatFirst = yield* measured(
          client,
          "The first new-format call after its deploy, its whole request",
          path(app.slug),
          "request",
        );
        const newFormat = yield* both("A warm new-format call", app.slug, "pong v0");
        const todays = yield* both("A warm today's-format call", today.slug, "pong today");
        const deploymentRead = "select d.app, d.id, d.owner, d.build, d.source_commit";
        const texts = (statements: ReadonlyArray<{ readonly text: string }>) =>
          statements.map((statement) => statement.text).sort();
        const beyond = (more: ReadonlyArray<string>, less: ReadonlyArray<string>) => {
          const left = [...more];
          for (const text of less) {
            const index = left.indexOf(text);
            expect(index, `the larger also makes: ${text}`).toBeGreaterThanOrEqual(0);
            left.splice(index, 1);
          }
          return left;
        };
        const unmatched = (from: ReadonlyArray<string>, against: ReadonlyArray<string>) => {
          const left = [...from];
          for (const text of against) {
            const index = left.indexOf(text);
            if (index >= 0) left.splice(index, 1);
          }
          return left;
        };
        const listingReads = [
          'SELECT "deployment"."requirements" AS',
          'SELECT "deployment"."id" AS "deployment:id","deployment"."code"',
        ];
        expect(
          newFormat.inside.count,
          "inside the call a warm new-format call makes two statements",
        ).toBe(2);
        expect(
          todays.inside.count,
          "inside the call a warm today's call makes two statements",
        ).toBe(2);
        expect(
          texts(newFormat.inside.statements),
          "both formats make the same statements inside the call",
        ).toEqual(texts(todays.inside.statements));
        expect(
          newFormat.request.count,
          "a warm new-format call's whole request makes seven statements, as it no longer lists before calling",
        ).toBe(7);
        expect(
          todays.request.count,
          "a warm today's call's whole request makes eight statements",
        ).toBe(8);
        const newFormatTexts = newFormat.request.statements.map((statement) => statement.text);
        const todaysTexts = todays.request.statements.map((statement) => statement.text);
        expect(
          unmatched(newFormatTexts, todaysTexts).map((text) =>
            text.slice(0, deploymentRead.length),
          ),
          "beyond a today's call's statements, a new-format call's request reads only its own deployment, once",
        ).toEqual([deploymentRead]);
        expect(
          unmatched(todaysTexts, newFormatTexts)
            .map((text) => listingReads.find((read) => text.startsWith(read)) ?? text.slice(0, 80))
            .sort(),
          "of a today's call's statements, a new-format call's request leaves out exactly the two its listing made",
        ).toEqual([...listingReads].sort());
        yield* evidence.json("local-first-statements.json", newFormatFirst.statements);
        expect(
          beyond(
            newFormatFirst.statements
              .filter((statement) => !statement.background)
              .map((statement) => statement.text),
            newFormat.request.statements.map((statement) => statement.text),
          ),
          "the first new-format call after its deploy makes a warm call's statements of its own, without reading its deployment again, leaving out the app's tool listing it starts in the background",
        ).toEqual([]);
        yield* evidence.json("local-statements.json", {
          newFormatFirst: { count: newFormatFirst.count, statements: newFormatFirst.statements },
          newFormat,
          todays,
        });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});

import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { body, type Session } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { keptClientApp } from "../support/kept-client-app.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Answered = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
  }),
});
const Pending = Schema.Struct({ status: Schema.String, requestId: Schema.String });

layer(HostedLive, { excludeTestServices: true })("A new-format app's question", (it) => {
  it.effect(scenarios.selfHostAppsQuestionAnswered.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, userOf, setAudience } = yield* selfHostAppsHostSetup;
        const mcp = yield* McpClient;
        const evidence = yield* Evidence;
        const app = yield* deploy(
          actors.owner,
          `Question ${randomUUID().slice(0, 8)}`,
          keptClientApp("question"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const admin = yield* userOf(actors.admin);
        const member = yield* userOf(actors.member);
        const connect = (actor: Session, label: string) =>
          Effect.gen(function* () {
            const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
              name: `Question ${label}`,
            });
            expect(issued.status, JSON.stringify(issued.body)).toBe(200);
            const key = yield* body(
              Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String }),
              issued,
            );
            const client = yield* mcp.connect(key.key, `question-${label}`, {
              organization: actors.organization.id,
              mode: "model",
            });
            const send = (step: string, name: string, args: unknown) =>
              client.use(`${label}: ${step}`, (client, signal) =>
                client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                  signal,
                }),
              );
            return {
              ask: (step: string) =>
                Effect.flatMap(
                  send(step, "call", {
                    calls: { path: `tools[${JSON.stringify(app.slug)}].ask`, input: {} },
                  }),
                  (result) => Schema.decodeUnknownEffect(Pending)(result.structuredContent),
                ),
              resume: (step: string, requestId: string, answer: string) =>
                send(step, "resume", {
                  requestId,
                  response: { action: "accept", content: { answer } },
                }),
            };
          });
        const asAdmin = yield* connect(actors.admin, "admin");
        const asMember = yield* connect(actors.member, "member");
        const adminAsked = yield* asAdmin.ask("admin asks");
        const memberAsked = yield* asMember.ask("member asks");
        const memberAnswered = yield* asMember.resume(
          "member answers",
          memberAsked.requestId,
          "from the member",
        );
        const adminAnswered = yield* asAdmin.resume(
          "admin answers",
          adminAsked.requestId,
          "from the admin",
        );
        yield* evidence.json("questions.json", {
          adminAsked,
          memberAsked,
          memberAnswered: memberAnswered.structuredContent ?? memberAnswered.content,
          adminAnswered: adminAnswered.structuredContent ?? adminAnswered.content,
        });
        const valueOf = (result: { readonly [key: string]: unknown }) =>
          Effect.map(
            Schema.decodeUnknownEffect(Answered)(result["structuredContent"]),
            (answered) => answered.execution.value.value,
          );
        expect(yield* valueOf(memberAnswered)).toBe(`${member.id}:from the member`);
        expect(yield* valueOf(adminAnswered)).toBe(`${admin.id}:from the admin`);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});

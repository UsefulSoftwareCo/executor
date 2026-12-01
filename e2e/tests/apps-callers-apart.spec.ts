import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { body, type Session } from "../support/api.ts";
import { callersApartApp } from "../support/callers-apart-app.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Answered = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
  }),
});
const Asked = Schema.Struct({ status: Schema.Literal("input-required"), requestId: Schema.String });

layer(HostedLive, { excludeTestServices: true })("Two callers of one new-format app", (it) => {
  it.effect(scenarios.selfHostAppsCallersApart.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, userOf, setAudience } = yield* selfHostAppsHostSetup;
        const mcp = yield* McpClient;
        const evidence = yield* Evidence;
        const app = yield* deploy(
          actors.owner,
          `Callers apart ${randomUUID().slice(0, 8)}`,
          callersApartApp("callers-apart"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const admin = yield* userOf(actors.admin);
        const member = yield* userOf(actors.member);
        const connect = (actor: Session, label: string) =>
          Effect.gen(function* () {
            const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
              name: `Callers apart ${label}`,
            });
            expect(issued.status, JSON.stringify(issued.body)).toBe(200);
            const key = yield* body(
              Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String }),
              issued,
            );
            yield* Effect.addFinalizer(() =>
              api
                .request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id })
                .pipe(Effect.ignore),
            );
            const client = yield* mcp.connect(key.key, `callers-apart-${label}`, {
              organization: actors.organization.id,
              mode: "model",
            });
            const send = (step: string, name: string, args: unknown) =>
              client.use(`${label}: ${step}`, (client, signal) =>
                client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                  signal,
                }),
              );
            const call = (step: string, tool: string) =>
              send(step, "call", {
                calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input: {} },
              });
            const value = (step: string, tool: string) =>
              Effect.flatMap(call(step, tool), (result) =>
                Effect.map(
                  Schema.decodeUnknownEffect(Answered)(result.structuredContent),
                  (answered) => answered.execution.value.value,
                ),
              );
            const asks = (step: string) =>
              Effect.flatMap(call(step, "ask"), (result) =>
                Schema.decodeUnknownEffect(Asked)(result.structuredContent),
              );
            const resume = (step: string, requestId: string, answer: string) =>
              Effect.map(
                send(step, "resume", {
                  requestId,
                  response: { action: "accept", content: { answer } },
                }),
                (result) => result.structuredContent ?? result.content,
              );
            return { value, asks, resume };
          });
        const asAdmin = yield* connect(actors.admin, "admin");
        const asMember = yield* connect(actors.member, "member");

        const inTurn = [
          yield* asAdmin.value("first", "caller"),
          yield* asMember.value("second", "caller"),
          yield* asAdmin.value("third", "caller"),
          yield* asMember.value("fourth", "caller"),
        ];
        expect(inTurn, "each call is its own caller's, in turn").toEqual([
          admin.id,
          member.id,
          admin.id,
          member.id,
        ]);

        const atOnce = yield* Effect.all(
          [
            asAdmin.value("at once, admin", "slow_caller"),
            asMember.value("at once, member", "slow_caller"),
          ],
          { concurrency: 2 },
        );
        expect(atOnce, "two calls at once, each its own caller's").toEqual([admin.id, member.id]);

        yield* asAdmin.asks("the admin's question");
        const membersQuestion = yield* asMember.asks("the member's question");
        const crossed = yield* asAdmin.resume(
          "the admin answers the member's question",
          membersQuestion.requestId,
          "from the admin",
        );
        const own = yield* asMember.resume(
          "the member answers their own question",
          membersQuestion.requestId,
          "from the member",
        );
        yield* evidence.json("callers-apart.json", { inTurn, atOnce, crossed, own });
        expect(crossed, "another member's question is not theirs to answer").toMatchObject({
          status: "unavailable",
          reason: "not-found",
        });
        expect(JSON.stringify(own), "and the refused answer did not use it up").not.toContain(
          '"reason":"not-found"',
        );
        expect(JSON.stringify(own)).not.toContain("from the admin");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});

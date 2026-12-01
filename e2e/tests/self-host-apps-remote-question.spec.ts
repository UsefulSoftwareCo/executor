import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { body, type Session } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import {
  askingToolName,
  memberMcpUpstream,
  modernRevision,
} from "../support/member-mcp-upstream.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Pending = Schema.Struct({
  status: Schema.Literal("input-required"),
  requestId: Schema.String,
});

layer(HostedLive, { excludeTestServices: true })("A remote's question mid-call", (it) => {
  it.effect(
    scenarios.selfHostAppsRemoteQuestion.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, redeploy, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const mcp = yield* McpClient;
          const evidence = yield* Evidence;
          const upstream = yield* memberMcpUpstream({
            manyTools: 3,
            extras: true,
            speaks: modernRevision,
          });
          const files = [memberToolsManifest, memberToolsApp(upstream.url)];
          const app = yield* deploy(
            actors.owner,
            `Remote question ${randomUUID().slice(0, 8)}`,
            files,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "work", upstream.many.token);
          yield* linkKey(actors.member, app.id, "work", upstream.few.token);
          const path = `tools[${JSON.stringify(app.slug)}].work.${askingToolName}`;
          const connect = (actor: Session, label: string) =>
            Effect.gen(function* () {
              const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
                name: `Remote question ${label}`,
              });
              expect(issued.status, JSON.stringify(issued.body)).toBe(200);
              const key = yield* body(
                Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String }),
                issued,
              );
              const client = yield* mcp.connect(key.key, `remote-question-${label}`, {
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
                  Effect.gen(function* () {
                    let result = yield* send(step, "call", { calls: { path, input: {} } });
                    yield* evidence.json(
                      `${label}-${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                      result.structuredContent ?? result.content,
                    );
                    const approval = Schema.decodeUnknownOption(
                      Schema.Struct({
                        status: Schema.Literal("approval-required"),
                        requestId: Schema.String,
                      }),
                    )(result.structuredContent);
                    if (approval._tag === "Some")
                      result = yield* send(`${step}: approve`, "resume", {
                        requestId: approval.value.requestId,
                        response: { action: "accept", content: {} },
                      });
                    yield* evidence.json(
                      `${label}-${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}-asked.json`,
                      result.structuredContent ?? result.content,
                    );
                    return yield* Schema.decodeUnknownEffect(Pending)(result.structuredContent);
                  }),
                answer: (step: string, requestId: string, confirm: boolean) =>
                  send(step, "resume", {
                    requestId,
                    response: { action: "accept", content: { confirm } },
                  }),
              };
            });
          const remoteCalls = Effect.map(upstream.received, (rows) =>
            rows.filter((row) => row.method === "tools/call" && row.tool === askingToolName),
          );
          const owner = yield* connect(actors.owner, "owner");
          const member = yield* connect(actors.member, "member");

          const asked = yield* owner.ask("The owner calls a tool whose remote asks");
          const callsAsked = (yield* remoteCalls).length;
          const byMember = yield* member.answer(
            "The member answers the owner's question",
            asked.requestId,
            false,
          );
          const callsAfterMember = (yield* remoteCalls).length;
          const byOwner = yield* owner.answer("The owner answers", asked.requestId, true);
          const callsAfterOwner = yield* remoteCalls;
          yield* evidence.json("answered.json", {
            asked,
            byMember: byMember.structuredContent ?? byMember.content,
            byOwner: byOwner.structuredContent ?? byOwner.content,
            calls: callsAfterOwner,
          });
          expect(callsAfterMember, "the remote never hears from another member").toBe(callsAsked);
          expect(
            JSON.stringify(byMember.structuredContent ?? byMember.content),
            "another member's answer is not the owner's answer",
          ).not.toContain('"answered":');
          const Answered = Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({
                ok: Schema.Literal(true),
                value: Schema.Struct({ member: Schema.String, answered: Schema.Unknown }),
              }),
            }),
          });
          const answered = yield* Schema.decodeUnknownEffect(Answered)(byOwner.structuredContent);
          expect(
            answered.execution.value.value,
            "the owner's answer reaches the owner's remote",
          ).toEqual({
            member: upstream.many.label,
            answered: { action: "accept", content: { confirm: true } },
          });
          expect(
            callsAfterOwner.length,
            "the question and its answer are the remote's two calls",
          ).toBe(callsAsked + 1);

          const again = yield* owner.ask("The owner asks again");
          const callsBefore = (yield* remoteCalls).length;
          yield* redeploy(actors.owner, app.id, files);
          const afterRedeploy = yield* owner.answer(
            "The owner answers after a redeploy",
            again.requestId,
            true,
          );
          const callsAfterRedeploy = (yield* remoteCalls).length;
          yield* evidence.json(
            "after-redeploy.json",
            afterRedeploy.structuredContent ?? afterRedeploy.content,
          );
          expect(
            callsAfterRedeploy,
            "a question answered after a redeploy is not sent to the remote",
          ).toBe(callsBefore);
          expect(
            JSON.stringify(afterRedeploy.structuredContent ?? afterRedeploy.content),
          ).toContain(
            "The app changed version after Executor checked this call, so the call did not run",
          );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});

import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { memberMcpUpstream } from "../support/member-mcp-upstream.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { callsReceived, nearTheEnd } from "../support/member-tools-proof.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
  remaining: Schema.Number,
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Boolean,
      value: Schema.optional(Schema.Unknown),
      error: Schema.optional(Schema.Unknown),
    }),
    toolCalls: Schema.Array(Schema.Struct({ outcome: Schema.String })),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Self-host member tools at full size", (it) => {
  it.effect(
    scenarios.selfHostAppsMemberToolsFullSize.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const upstream = yield* memberMcpUpstream({ manyTools: 3_000 });
          const app = yield* deploy(actors.owner, `Member tools ${randomUUID().slice(0, 8)}`, [
            memberToolsManifest,
            memberToolsApp(upstream.url),
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "work", upstream.many.token);
          yield* linkKey(actors.member, app.id, "work", upstream.few.token);
          const a = yield* agent(actors.owner, "linked-many");
          const b = yield* agent(actors.member, "linked-few");
          const c = yield* agent(actors.admin, "unlinked");

          const near = yield* nearTheEnd(upstream, upstream.many, 2);
          expect(near.count).toBe(3_000);
          const few = yield* upstream.toolNames(upstream.few);
          const pathOf = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
          const path = pathOf(`work.${near.name}`);
          const search = (who: typeof a, step: string, query: string, limit: number) =>
            who.tool(step, "search", { namespace: app.slug, query, limit }, Page);
          const call = (who: typeof a, step: string) =>
            Effect.flatMap(
              who.raw(step, "call", { calls: { path, input: { id: "issue-2999" } } }),
              (result) =>
                Effect.map(
                  Schema.decodeUnknownEffect(Called)(result.structuredContent),
                  (called) => ({
                    ...called.execution,
                    shown: JSON.stringify(result.structuredContent),
                  }),
                ),
            );

          const aAll = yield* search(a, "A searches every tool", "", 50);
          const aFound = yield* search(a, "A searches for a tool near the end", near.name, 50);
          const aFew = yield* search(a, "A searches for one of B's tools", few[0] ?? "", 50);
          const bAll = yield* search(b, "B searches every tool", "", 500);
          const bFound = yield* search(b, "B searches for A's tool", near.name, 50);
          const cAll = yield* search(c, "C searches every tool", "", 50);

          yield* upstream.forget;
          const aCall = yield* call(a, "A calls the tool");
          const bCall = yield* call(b, "B calls the same tool");
          const cCall = yield* call(c, "C calls the same tool");
          const received = yield* callsReceived(upstream, near.name);
          yield* evidence.json("full-size-members.json", {
            tools: { a: aAll.items.length + aAll.remaining, b: bAll.items.length + bAll.remaining },
            near: near.name,
            received,
          });

          expect(
            aAll.items.length + aAll.remaining,
            "A: the app's ping and 3,000 remote tools",
          ).toBe(3_001);
          expect(aFound.items.map((item) => item.path)).toContain(path);
          expect(
            aFew.items.map((item) => item.path),
            "none of B's tools is in A's list",
          ).not.toContain(pathOf(`work.${few[0]}`));
          expect(bAll.remaining).toBe(0);
          expect(
            bAll.items.map((item) => item.path).toSorted(),
            "B: the app's ping and B's 12 remote tools, nothing of A's",
          ).toEqual(["ping", ...few.map((name) => `work.${name}`)].map(pathOf).toSorted());
          expect(
            bFound.items.map((item) => item.path),
            "A's tool is not in B's list",
          ).not.toContain(path);
          expect(
            cAll.items.map((item) => item.path).toSorted(),
            "C, unlinked: the app's ping, and connect in place of the account's tools",
          ).toEqual([pathOf("connect"), pathOf("ping")].toSorted());
          expect(cAll.remaining).toBe(0);

          expect(
            aCall.toolCalls.map((entry) => entry.outcome),
            aCall.shown,
          ).toEqual(["success"]);
          expect(aCall.value, aCall.shown).toEqual({
            ok: true,
            value: { member: "many", tool: near.name, arguments: { id: "issue-2999" } },
          });
          expect(bCall.value.ok, bCall.shown).toBe(false);
          const bTold = JSON.stringify(bCall.value.error);
          expect(bTold, bCall.shown).toContain(
            `did not run work.${near.name} (failed): Unknown tool: ${near.name}`,
          );
          expect(cCall.value.ok, cCall.shown).toBe(false);
          const cTold = JSON.stringify(cCall.value.error);
          expect(cTold, cCall.shown).toContain("NotLinked");
          expect(cTold, cCall.shown).toContain('account: \\"work\\"');
          expect(
            received,
            "A's call went out with A's key, B's with B's, and C's not at all",
          ).toEqual([
            { member: "many", status: 200 },
            { member: "few", status: 200 },
          ]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});

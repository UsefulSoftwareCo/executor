import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { calendarTools, trackerTools } from "../support/member-mcp-upstream.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { memberUpstreamApp, memberUpstreamPath } from "../support/member-upstream-app.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Facts = Schema.Struct({
  address: Schema.Struct({
    url: Schema.String,
    status: Schema.Literals(["ready", "pending", "failed"]),
  }),
});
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

layer(HostedLive, { excludeTestServices: true })("Cloud member tools at full size", (it) => {
  it.effect(
    scenarios.cloudAppsMemberToolsFullSize.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const manyKey = `many-${randomUUID()}`;
          const fewKey = `few-${randomUUID()}`;
          const many = trackerTools(3_000).map((tool) => tool.name);
          const few = calendarTools.map((tool) => tool.name);
          const upstream = yield* deploy(
            actors.owner,
            `Member upstream ${randomUUID().slice(0, 8)}`,
            memberUpstreamApp("member-upstream", {
              [manyKey]: { label: "many", tools: many },
              [fewKey]: { label: "few", tools: few },
            }),
          );
          const facts = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${upstream.id}/host`),
            );
            if (found.address.status === "failed")
              return yield* Effect.die(new Error("The upstream app's address failed"));
            if (found.address.status !== "ready")
              return yield* Effect.fail(new Error("The upstream app's address is not ready"));
            return found;
          }).pipe(Effect.retry(Schedule.spaced("5 seconds")), Effect.timeout("10 minutes"));
          const upstreamUrl = new URL(memberUpstreamPath, facts.address.url).href;
          const initialised = yield* Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient;
            const response = yield* client.execute(
              HttpClientRequest.post(upstreamUrl).pipe(
                HttpClientRequest.setHeaders({
                  accept: "application/json, text/event-stream",
                  "x-member-key": manyKey,
                }),
                HttpClientRequest.bodyText(
                  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
                  "application/json",
                ),
              ),
            );
            if (response.status !== 200)
              return yield* Effect.fail(new Error(`The upstream answered ${response.status}`));
            return response.status;
          }).pipe(
            Effect.provide(FetchHttpClient.layer),
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 24 }),
          );
          expect(initialised).toBe(200);

          const app = yield* deploy(actors.owner, `Member tools ${randomUUID().slice(0, 8)}`, [
            memberToolsManifest,
            memberToolsApp(upstreamUrl),
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "work", manyKey);
          yield* linkKey(actors.member, app.id, "work", fewKey);
          const a = yield* agent(actors.owner, "linked-many");
          const b = yield* agent(actors.member, "linked-few");
          const c = yield* agent(actors.admin, "unlinked");

          const near = many[many.length - 2] ?? "";
          const pathOf = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
          const path = pathOf(`work.${near}`);
          const search = (who: typeof a, step: string, query: string, limit: number) =>
            who.tool(step, "search", { namespace: app.slug, query, limit }, Page);
          const call = (who: typeof a, step: string) =>
            Effect.flatMap(who.raw(step, "call", { calls: { path, input: {} } }), (result) =>
              Effect.map(
                Schema.decodeUnknownEffect(Called)(result.structuredContent),
                (called) => ({
                  ...called.execution,
                  shown: JSON.stringify(result.structuredContent),
                }),
              ),
            );

          const aAll = yield* search(a, "A searches every tool", "", 50);
          const aFound = yield* search(a, "A searches for a tool near the end", near, 50);
          const aFew = yield* search(a, "A searches for one of B's tools", few[0] ?? "", 50);
          const bAll = yield* search(b, "B searches every tool", "", 500);
          const bFound = yield* search(b, "B searches for A's tool", near, 50);
          const cAll = yield* search(c, "C searches every tool", "", 50);
          const aCall = yield* call(a, "A calls the tool");
          const bCall = yield* call(b, "B calls the same tool");
          const cCall = yield* call(c, "C calls the same tool");
          yield* evidence.json("full-size-members.json", {
            tools: { a: aAll.items.length + aAll.remaining, b: bAll.items.length + bAll.remaining },
            near,
            calls: { a: aCall.value, b: bCall.value, c: cCall.value },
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
            value: { member: "many", tool: near },
          });
          expect(bCall.value.ok, bCall.shown).toBe(false);
          expect(JSON.stringify(bCall.value.error), bCall.shown).toContain(
            `did not run work.${near} (failed): Unknown tool: ${near}`,
          );
          expect(cCall.value.ok, cCall.shown).toBe(false);
          const cTold = JSON.stringify(cCall.value.error);
          expect(cTold, cCall.shown).toContain("NotLinked");
          expect(cTold, cCall.shown).toContain('account: \\"work\\"');
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    25 * 60_000,
  );
});

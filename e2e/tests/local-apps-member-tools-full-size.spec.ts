import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { memberMcpUpstream } from "../support/member-mcp-upstream.ts";
import { memberToolsApp } from "../support/member-tools-app.ts";
import {
  callPath,
  callsReceived,
  linkLocalMemberKey,
  nearTheEnd,
  searchAll,
} from "../support/member-tools-proof.ts";
import { Target } from "../support/platform.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });

layer(TestLive, { excludeTestServices: true })("Local member tools at full size", (it) => {
  it.effect(scenarios.localAppsMemberToolsFullSize.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 3_000 });
        const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
          (file) => file.path === "package.json",
        );
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Member tools", files: [manifest, memberToolsApp(upstream.url)] },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const target2999 = yield* nearTheEnd(upstream, upstream.many, 2);
        expect(target2999.count).toBe(3_000);
        const pathOf = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const path = pathOf(`work.${target2999.name}`);
        const client = yield* mcp.connect(target.apiKey, "local-apps-member-tools-full-size");

        const unlinkedSearch = yield* searchAll(client, "Search before linking", app.slug, "");
        const unlinkedCall = yield* callPath(client, "Call before linking", path, {});
        const unlinkedReached = yield* callsReceived(upstream, target2999.name);
        yield* evidence.json("before-linking.json", {
          search: unlinkedSearch,
          call: unlinkedCall.answer,
          reached: unlinkedReached,
        });
        expect(
          unlinkedSearch.items.map((item) => item.path).toSorted(),
          "the app's own tool, and connect in place of the unlinked account's",
        ).toEqual([pathOf("connect"), pathOf("ping")].toSorted());
        expect(unlinkedSearch.remaining).toBe(0);
        expect(unlinkedCall.execution.value.ok).toBe(false);
        const notLinked = JSON.stringify(unlinkedCall.execution.value.error);
        expect(notLinked).toContain("NotLinked");
        expect(notLinked).toContain('account: \\"work\\"');
        expect(unlinkedReached, "nothing reached the remote server").toEqual([]);

        yield* linkLocalMemberKey(session, headers, app.id, upstream.many.token, "Tracker");
        const everything = yield* searchAll(client, "Search the app's tools", app.slug, "");
        const found = yield* searchAll(
          client,
          "Search for a tool near the end of the list",
          app.slug,
          target2999.name,
        );
        yield* upstream.forget;
        const called = yield* callPath(client, "Call the tool search found", path, {
          id: "issue-2999",
          text: "from the full-size proof",
        });
        const received = yield* callsReceived(upstream, target2999.name);
        yield* evidence.json("full-size.json", {
          tools: everything.items.length + everything.remaining,
          found: found.items.map((item) => item.path),
          called: called.answer,
          received,
        });

        expect(
          everything.items.length + everything.remaining,
          "the app's own ping and 3,000 remote tools",
        ).toBe(3_001);
        expect(found.items.map((item) => item.path)).toContain(path);
        expect(called.execution.toolCalls.map((entry) => entry.outcome)).toEqual(["success"]);
        expect(called.execution.value).toEqual({
          ok: true,
          value: {
            member: "many",
            tool: target2999.name,
            arguments: { id: "issue-2999", text: "from the full-size proof" },
          },
        });
        expect(
          received,
          "the call reached the remote server once, with the member's own key",
        ).toEqual([{ member: "many", status: 200 }]);

        const late = "late_added_tool";
        yield* upstream.addTool(upstream.many, {
          name: late,
          description: "A tool the remote server added after the member's list was stored",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true },
        });
        const lateCall = yield* callPath(
          client,
          "Call the late tool by name",
          pathOf(`work.${late}`),
          {},
        );
        const lateReached = yield* callsReceived(upstream, late);
        yield* evidence.json("late-tool.json", { call: lateCall.answer, reached: lateReached });
        expect(lateCall.execution.value).toEqual({
          ok: true,
          value: { member: "many", tool: late, arguments: {} },
        });
        expect(lateReached).toEqual([{ member: "many", status: 200 }]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});

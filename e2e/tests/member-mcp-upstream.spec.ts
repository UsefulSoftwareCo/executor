import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Redacted } from "effect";
import {
  askingToolName,
  boardActionName,
  boardToolName,
  boardUri,
  mcpAppMimeType,
  memberMcpUpstream,
  notesUri,
  slowToolName,
  summaryPromptName,
  memberUpstreamProtocol,
  upstreamClient,
  upstreamRaw,
  type UpstreamAnswer,
} from "../support/member-mcp-upstream.ts";

const answers: ReadonlyArray<UpstreamAnswer> = ["json", "stream"];

layer(NodeServices.layer, { excludeTestServices: true })("The member MCP stand-in", (it) => {
  for (const answer of answers)
    it.effect(`each token lists its own tools and skill through the MCP SDK (${answer})`, () =>
      Effect.gen(function* () {
        const upstream = yield* memberMcpUpstream({ answer });
        const many = yield* upstreamClient(upstream, upstream.many);
        const few = yield* upstreamClient(upstream, upstream.few);
        expect(many.revision).toBe(memberUpstreamProtocol);
        const manyNames = yield* many.allTools;
        const fewNames = yield* few.allTools;
        expect(manyNames).toHaveLength(3_000);
        expect(new Set(manyNames).size).toBe(3_000);
        expect(fewNames).toHaveLength(12);
        expect(fewNames.filter((name) => manyNames.includes(name))).toEqual([]);
        const manySkills = yield* many.use("list the many member's skills", (_, skills) =>
          skills.list(),
        );
        const fewSkills = yield* few.use("list the few member's skills", (_, skills) =>
          skills.list(),
        );
        expect(manySkills.skills.map((skill) => skill.uri)).toEqual([
          "skill://tracker-guide/SKILL.md",
        ]);
        expect(fewSkills.skills.map((skill) => skill.uri)).toEqual([
          "skill://calendar-guide/SKILL.md",
        ]);
        const file = yield* many.use("read the many member's skill", (_, skills) =>
          skills.read(manySkills.skills[0]!),
        );
        expect(file.verified).toBe(true);
        expect(new TextDecoder().decode(file.bytes)).toContain("name: tracker-guide");
        const called = yield* few.use("call a calendar tool", (mcp) =>
          mcp.callTool({ name: "find_free_time", arguments: { when: "today" } }),
        );
        expect(called.structuredContent).toEqual({
          member: "few",
          tool: "find_free_time",
          arguments: { when: "today" },
        });
      }).pipe(Effect.scoped),
    );

  it.effect("a client that probes for the 2026 revision falls back to the session revision", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 3 });
      const probing = yield* upstreamClient(upstream, upstream.many, { negotiation: "auto" });
      expect(probing.revision).toBe(memberUpstreamProtocol);
      expect(yield* probing.allTools).toHaveLength(3);
    }).pipe(Effect.scoped),
  );

  it.effect("the answer is JSON or an event stream, as the setting says", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 3 });
      const raw = upstreamRaw(upstream);
      const json = yield* raw.initialize(upstream.many);
      expect(json.status).toBe(200);
      expect(json.type).toContain("application/json");
      yield* upstream.answerAs("stream");
      const stream = yield* raw.initialize(upstream.many);
      expect(stream.type).toContain("text/event-stream");
      expect(stream.text).toMatch(/^event: message\ndata: \{/u);
    }).pipe(Effect.scoped),
  );

  it.effect("no token, an unknown token, or a missing, foreign or closed session is refused", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 3 });
      const raw = upstreamRaw(upstream);
      const anonymous = yield* raw.post({ id: 1, method: "initialize", params: {} }, {});
      expect(anonymous.status).toBe(401);
      expect(anonymous.challenge).toContain("Bearer");
      const unknown = yield* raw.post(
        { id: 1, method: "initialize", params: {} },
        { authorization: "Bearer not-a-member" },
      );
      expect(unknown.status).toBe(401);
      const opened = yield* raw.initialize(upstream.many);
      expect(opened.session).not.toBeNull();
      const session = opened.session ?? "";
      expect((yield* raw.list(upstream.many, session)).status).toBe(200);
      const without = yield* raw.post(
        { id: 2, method: "tools/list" },
        { authorization: `Bearer ${upstream.many.token}` },
      );
      expect(without.status).toBe(400);
      expect((yield* raw.list(upstream.few, session)).status).toBe(404);
      const wrongVersion = yield* raw.list(upstream.many, session, {
        "mcp-protocol-version": "2024-01-01",
      });
      expect(wrongVersion.status).toBe(400);
      expect((yield* raw.close(upstream.many, session)).status).toBe(204);
      expect((yield* raw.list(upstream.many, session)).status).toBe(404);
    }).pipe(Effect.scoped),
  );

  it.effect("a tool added or removed during the test is listed, callable or refused at once", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 30 });
      const many = yield* upstreamClient(upstream, upstream.many);
      yield* upstream.addTool(upstream.many, {
        name: "brand_new",
        description: "A tool added a moment ago",
        inputSchema: { type: "object", properties: {} },
      });
      yield* upstream.removeTool(upstream.many, "list_issue_1");
      const names = yield* many.allTools;
      expect(names).toContain("brand_new");
      expect(names).not.toContain("list_issue_1");
      expect(names).toHaveLength(30);
      const added = yield* many.use("call the added tool", (mcp) =>
        mcp.callTool({ name: "brand_new", arguments: {} }),
      );
      expect(added.structuredContent).toEqual({ member: "many", tool: "brand_new", arguments: {} });
      const removed = yield* many
        .use("call the removed tool", (mcp) =>
          mcp.callTool({ name: "list_issue_1", arguments: {} }),
        )
        .pipe(Effect.flip);
      expect(String(Redacted.value(removed.cause))).toContain("Unknown tool: list_issue_1");
      expect(yield* upstream.toolNames(upstream.few)).toHaveLength(12);
    }).pipe(Effect.scoped),
  );

  it.effect("it records every request, so a call that did not list first can be told apart", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 30 });
      const many = yield* upstreamClient(upstream, upstream.many);
      yield* many.use("call without listing", (mcp) =>
        mcp.callTool({ name: "get_issue_1", arguments: { id: "7" } }),
      );
      const posted = (yield* upstream.received).filter((entry) => entry.httpMethod === "POST");
      const methods = posted.map((entry) => entry.method);
      expect(methods).not.toContain("tools/list");
      expect(posted.find((entry) => entry.method === "tools/call")).toMatchObject({
        member: "many",
        tool: "get_issue_1",
        status: 200,
      });
      const sessions = posted
        .filter((entry) => entry.method !== "initialize")
        .map((entry) => entry.session);
      expect(new Set(sessions).size).toBe(1);
      yield* upstream.forget;
      yield* many.allTools;
      expect((yield* upstream.received).map((entry) => entry.method)).toContain("tools/list");
    }).pipe(Effect.scoped),
  );

  it.effect("a long list can be paged, and the SDK walks every page", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ pageSize: 500 });
      const many = yield* upstreamClient(upstream, upstream.many);
      expect(yield* many.allTools).toHaveLength(3_000);
      const cursors = (yield* upstream.received)
        .filter((entry) => entry.method === "tools/list")
        .map((entry) => entry.cursor);
      expect(cursors).toEqual([null, "500", "1000", "1500", "2000", "2500"]);
    }).pipe(Effect.scoped),
  );

  it.effect("each member lists and reads their own resources and template", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 3 });
      const many = yield* upstreamClient(upstream, upstream.many);
      const few = yield* upstreamClient(upstream, upstream.few);
      const manyListed = yield* many.use("list the many member's resources", (mcp) =>
        mcp.listResources(),
      );
      const fewListed = yield* few.use("list the few member's resources", (mcp) =>
        mcp.listResources(),
      );
      expect(manyListed.resources.map((resource) => resource.uri)).toEqual([
        notesUri("tracker"),
        boardUri("tracker"),
      ]);
      expect(fewListed.resources.map((resource) => resource.uri)).toEqual([
        notesUri("calendar"),
        boardUri("calendar"),
      ]);
      const templates = yield* many.use("list the many member's templates", (mcp) =>
        mcp.listResourceTemplates(),
      );
      expect(templates.resourceTemplates.map((template) => template.uriTemplate)).toEqual([
        "memo://tracker/notes/{id}",
      ]);
      const notes = yield* many.use("read the notes", (mcp) =>
        mcp.readResource({ uri: notesUri("tracker") }),
      );
      expect(notes.contents).toEqual([
        { uri: notesUri("tracker"), mimeType: "text/plain", text: "Notes of many" },
      ]);
      const expanded = yield* many.use("read a note through the template", (mcp) =>
        mcp.readResource({ uri: "memo://tracker/notes/7" }),
      );
      expect(JSON.stringify(expanded.contents)).toContain("Note 7 of many");
      const foreign = yield* few
        .use("read the other member's notes", (mcp) =>
          mcp.readResource({ uri: notesUri("tracker") }),
        )
        .pipe(Effect.flip);
      expect(String(Redacted.value(foreign.cause))).toContain("Unknown resource");
    }).pipe(Effect.scoped),
  );

  it.effect("the ui:// resource answers as text/html;profile=mcp-app with its _meta", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 3 });
      const many = yield* upstreamClient(upstream, upstream.many);
      const board = yield* many.use("read the board", (mcp) =>
        mcp.readResource({ uri: boardUri("tracker") }),
      );
      expect(board.contents).toEqual([
        expect.objectContaining({
          uri: boardUri("tracker"),
          mimeType: mcpAppMimeType,
          _meta: { ui: { prefersBorder: true } },
        }),
      ]);
      expect(JSON.stringify(board.contents)).toContain(boardActionName("tracker"));
      const listed = yield* many.use("list the many member's resources", (mcp) =>
        mcp.listResources(),
      );
      expect(
        listed.resources.find((resource) => resource.uri === boardUri("tracker")),
      ).toMatchObject({ mimeType: mcpAppMimeType, _meta: { ui: { prefersBorder: true } } });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "the board tools are listed only to a client declaring the UI extension, and the call-back runs",
    () =>
      Effect.gen(function* () {
        const upstream = yield* memberMcpUpstream({ manyTools: 3 });
        const plain = yield* upstreamClient(upstream, upstream.many);
        expect(yield* plain.allTools).not.toContain(boardToolName("tracker"));
        const withUi = yield* upstreamClient(upstream, upstream.many, { ui: true });
        const listed = yield* withUi.use("list as a UI client", (mcp) => mcp.listTools());
        const board = listed.tools.find((tool) => tool.name === boardToolName("tracker"));
        const action = listed.tools.find((tool) => tool.name === boardActionName("tracker"));
        expect(board?._meta).toEqual({ ui: { resourceUri: boardUri("tracker") } });
        expect(action?._meta).toEqual({ ui: { visibility: ["app"] } });
        const called = yield* withUi.use("call back from the board", (mcp) =>
          mcp.callTool({ name: boardActionName("tracker"), arguments: { card: "7" } }),
        );
        expect(called.structuredContent).toEqual({
          member: "many",
          tool: boardActionName("tracker"),
          arguments: { card: "7" },
        });
        const fewUi = yield* upstreamClient(upstream, upstream.few, { ui: true });
        const fewNames = (yield* fewUi.use("list as the few member's UI client", (mcp) =>
          mcp.listTools(),
        )).tools.map((tool) => tool.name);
        expect(fewNames).toContain(boardToolName("calendar"));
        expect(fewNames).not.toContain(boardToolName("tracker"));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "each member's prompt takes its argument, and completion offers that member's topics",
    () =>
      Effect.gen(function* () {
        const upstream = yield* memberMcpUpstream({ manyTools: 3 });
        const many = yield* upstreamClient(upstream, upstream.many);
        const few = yield* upstreamClient(upstream, upstream.few);
        const prompts = yield* many.use("list the many member's prompts", (mcp) =>
          mcp.listPrompts(),
        );
        expect(prompts.prompts.map((prompt) => prompt.name)).toEqual([
          summaryPromptName("tracker"),
        ]);
        expect(prompts.prompts[0]?.arguments).toEqual([
          { name: "topic", description: "What to summarise", required: true },
        ]);
        const got = yield* many.use("get the prompt", (mcp) =>
          mcp.getPrompt({ name: summaryPromptName("tracker"), arguments: { topic: "sprint" } }),
        );
        expect(JSON.stringify(got.messages)).toContain("Summarise the sprint for many");
        const manyComplete = yield* many.use("complete the topic", (mcp) =>
          mcp.complete({
            ref: { type: "ref/prompt", name: summaryPromptName("tracker") },
            argument: { name: "topic", value: "r" },
          }),
        );
        expect(manyComplete.completion.values).toEqual(["release", "roadmap"]);
        const fewComplete = yield* few.use("complete the few member's topic", (mcp) =>
          mcp.complete({
            ref: { type: "ref/prompt", name: summaryPromptName("calendar") },
            argument: { name: "topic", value: "r" },
          }),
        );
        expect(fewComplete.completion.values).toEqual(["review"]);
      }).pipe(Effect.scoped),
  );

  it.effect("the slow tool sends progress and a log line on its stream before it answers", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 3, extras: true });
      const many = yield* upstreamClient(upstream, upstream.many);
      const { result, steps } = yield* many.progressOf(slowToolName);
      expect(steps).toEqual([1, 2]);
      expect(result.structuredContent).toEqual({
        member: "many",
        tool: slowToolName,
        progressed: 2,
      });
      expect(many.logs).toEqual(["report for many"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a tool asks mid-call: a client without elicitation refuses, one with it answers", () =>
    Effect.gen(function* () {
      const upstream = yield* memberMcpUpstream({ manyTools: 3, extras: true });
      const refusing = yield* upstreamClient(upstream, upstream.many);
      const refused = yield* refusing.use("call the asking tool without elicitation", (mcp) =>
        mcp.callTool({ name: askingToolName, arguments: {} }),
      );
      expect(refused.structuredContent).toMatchObject({ member: "many", elicitation: "refused" });
      const answering = yield* upstreamClient(upstream, upstream.many, {
        answer: { confirm: true },
      });
      const answered = yield* answering.use("call the asking tool with elicitation", (mcp) =>
        mcp.callTool({ name: askingToolName, arguments: {} }),
      );
      expect(answered.structuredContent).toMatchObject({
        member: "many",
        elicitation: "answered",
        answer: { action: "accept", content: { confirm: true } },
      });
      const responses = (yield* upstream.received).filter((entry) => entry.responseTo !== null);
      expect(responses).toHaveLength(2);
      expect(responses.every((entry) => entry.status === 202)).toBe(true);
    }).pipe(Effect.scoped),
  );
});

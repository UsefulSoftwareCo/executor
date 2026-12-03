import { expect, it } from "@effect/vitest";
import { Ask, McpServer, RemoteMcp } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

/**
 * An app that mounts its own tools, `Ask.layer`, a registered skill with a supporting file and a
 * `RemoteMcp.proxy` side by side, as an author does: each keeps working with the others there.
 */

const echo = {
  name: "echo",
  description: "Echo the text back",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};
const confirm = {
  name: "confirm",
  description: "Ask the person to confirm, then answer",
  inputSchema: { type: "object", properties: {} },
};

const UPSTREAM_STATE = "upstream-state-1";

/** A 2026-07-28 remote whose `confirm` asks the person by result before it answers. */
const remote = HttpClient.make((request) =>
  Effect.sync(() => {
    const message =
      request.body._tag === "Uint8Array"
        ? JSON.parse(new TextDecoder().decode(request.body.body))
        : {};
    const answer = (result: object) =>
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), {
          headers: { "content-type": "application/json" },
        }),
      );
    switch (request.headers["mcp-method"]) {
      case "server/discover":
        return answer({
          resultType: "complete",
          ttlMs: 0,
          cacheScope: "private",
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "upstream", version: "1.0.0" } },
        });
      case "tools/list":
        return answer({
          resultType: "complete",
          ttlMs: 0,
          cacheScope: "private",
          tools: [echo, confirm],
        });
      case "tools/call": {
        const params = message.params;
        if (params.name === "echo")
          return answer({
            resultType: "complete",
            content: [{ type: "text", text: params.arguments.text }],
          });
        if (params.requestState === undefined)
          return answer({
            resultType: "input_required",
            inputRequests: {
              go: {
                method: "elicitation/create",
                params: {
                  mode: "form",
                  message: "Go ahead upstream?",
                  requestedSchema: {
                    type: "object",
                    properties: { go: { type: "boolean" } },
                    required: ["go"],
                  },
                },
              },
            },
            requestState: UPSTREAM_STATE,
          });
        const reply = params.inputResponses?.go;
        return answer({
          resultType: "complete",
          content: [
            {
              type: "text",
              text:
                params.requestState === UPSTREAM_STATE && reply?.action === "accept"
                  ? `upstream went ahead: ${reply.content.go}`
                  : `upstream got ${JSON.stringify(params.requestState)}`,
            },
          ],
        });
      }
      default:
        return HttpClientResponse.fromWeb(
          request,
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32601, message: "Method not found" },
            }),
            { headers: { "content-type": "application/json" } },
          ),
        );
    }
  }),
);

const AskOwn = Tool.make("ask_own", {
  description: "Ask the person to confirm, then answer",
  success: Schema.String,
});
const OwnTools = Toolkit.make(AskOwn);
const OwnToolsLive = OwnTools.toLayer({
  ask_own: () =>
    Ask.ask({
      message: "Go ahead here?",
      schema: Schema.Struct({ confirm: Schema.Boolean }),
    }).pipe(
      Effect.map(({ confirm }) => (confirm ? "went ahead here" : "stopped here")),
      Effect.catchTag("ElicitationDeclined", () => Effect.succeed("stopped here")),
    ),
});

const skillMd =
  "---\nname: helper\ndescription: How to use this app.\n---\n\nRead extra/more.md.\n";
const moreMd = "More about this app.\n";

const app = Layer.mergeAll(
  McpServer.toolkit(OwnTools).pipe(Layer.provide(OwnToolsLive)),
  Ask.layer,
  McpServer.skill({
    uri: "skill://helper/SKILL.md",
    files: { "SKILL.md": skillMd, "extra/more.md": moreMd },
  }),
  RemoteMcp.proxy({
    url: "https://remote.example.test/mcp",
    prefix: "remote",
    description: "An upstream that asks by result.",
  }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "remote-alongside",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect("lists its own tools and the remote's side by side", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, { http: remote, print: "none" });
    expect((yield* test.listTools({ as: "u1" })).map((tool) => tool.name).toSorted()).toEqual([
      "ask_own",
      "remote.confirm",
      "remote.echo",
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "a remote tool that asks by result finishes on its continuation with Ask.layer mounted",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, { http: remote, print: "none" });
      const asked = yield* test.callTool("remote.confirm", {}, { as: "u1" });
      expect(asked.resultType).toBe("input_required");
      expect(asked.questions).toEqual({ go: { message: "Go ahead upstream?" } });
      expect(asked.requestState).toBeTypeOf("string");
      expect(asked.requestState).not.toContain(UPSTREAM_STATE);
      const answered = yield* test.callTool(
        "remote.confirm",
        {},
        {
          as: "u1",
          requestState: asked.requestState,
          answers: { go: { action: "accept", content: { go: true } } },
        },
      );
      expect(answered.errors).toEqual([]);
      expect(answered.resultType).toBe("complete");
      expect(answered.text).toBe("upstream went ahead: true");
    }).pipe(Effect.scoped),
);

it.effect("the app's own question still finishes on its continuation beside the remote", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, { http: remote, print: "none" });
    const asked = yield* test.callTool("ask_own", {}, { as: "u1" });
    expect(asked.resultType).toBe("input_required");
    expect(asked.questions).toEqual({ q0: { message: "Go ahead here?" } });
    const answered = yield* test.callTool(
      "ask_own",
      {},
      {
        as: "u1",
        requestState: asked.requestState,
        answers: { q0: { action: "accept", content: { confirm: true } } },
      },
    );
    expect(answered.structured).toBe("went ahead here");
  }).pipe(Effect.scoped),
);

it.effect("a remote's request state answers none of the app's own questions", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, { http: remote, print: "none" });
    const remoteAsked = yield* test.callTool("remote.confirm", {}, { as: "u1" });
    const crossed = yield* test.callTool(
      "ask_own",
      {},
      {
        as: "u1",
        requestState: remoteAsked.requestState,
        answers: { q0: { action: "accept", content: { confirm: true } } },
      },
    );
    expect(crossed.resultType).toBe("input_required");
    expect(crossed.questions).toEqual({ q0: { message: "Go ahead here?" } });
  }).pipe(Effect.scoped),
);

it.effect("the app's own request state, altered, is refused", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, { http: remote, print: "none" });
    const asked = yield* test.callTool("ask_own", {}, { as: "u1" });
    const state = asked.requestState ?? "";
    const altered = `${state.slice(0, -2)}${state.endsWith("AA") ? "BB" : "AA"}`;
    const refused = yield* Effect.exit(
      test.callTool(
        "ask_own",
        {},
        {
          as: "u1",
          requestState: altered,
          answers: { q0: { action: "accept", content: { confirm: true } } },
        },
      ),
    );
    expect(String(refused)).toContain("requestState failed verification");
  }).pipe(Effect.scoped),
);

it.effect("lists and reads the registered skill and its supporting file beside the remote", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(app, { http: remote, print: "none" });
    const skills = yield* test.listSkills({ as: "u1" });
    expect(skills.map((skill) => skill.uri)).toEqual(["skill://helper/SKILL.md"]);
    expect((yield* test.readSkill("skill://helper/SKILL.md", { as: "u1" })).text).toBe(skillMd);
    expect((yield* test.readSkill("skill://helper/extra/more.md", { as: "u1" })).text).toBe(moreMd);
  }).pipe(Effect.scoped),
);

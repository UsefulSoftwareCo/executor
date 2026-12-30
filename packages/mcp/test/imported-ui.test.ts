import { expect } from "@effect/vitest";
import {
  makeControlledClock,
  property,
  requestHeader,
  tests,
  type ControlledClock,
} from "@executor-js/lab";
import type {
  AccountId,
  AppId,
  AppSlug,
  ApprovalRequestId,
  OwnerId,
  Tool as AppTool,
  ToolCallResult,
  ToolName,
  VersionId,
} from "@executor-js/sdk/core";
import { Clock, Context, Deferred, Effect, Fiber, Option, Predicate, Schema, Stream } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { defaultMcpLimits, makeMcp, type ElicitationMode, type McpBackend } from "../src/index.ts";
import declarations from "./imported-ui.verifies.ts";

type Message = Readonly<Record<string, unknown>>;
const record = (value: unknown): Message => (Predicate.isReadonlyObject(value) ? value : {});
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const Caller = Context.Reference<string>("test/mcp-imported-ui/Caller", {
  defaultValue: () => "nobody",
});

const generic = ["call", "describe", "execute", "resume", "search", "skills"];
const extension = { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } };
const page = "ui://fixture/board.html";
const boardsPage = "ui://boards/ui%3A%2F%2Ffixture%2Fboard.html";
const version = "dpl_1" as VersionId;

interface Call {
  readonly app: string;
  readonly tool: string;
  readonly input: unknown;
}

const appOf = (slug: string) => ({
  id: `app_${slug}` as AppId,
  slug: slug as AppSlug,
  name: slug,
  activeVersion: version,
});

const tool = (
  app: string,
  name: string,
  accounts: ReadonlyArray<string>,
  meta?: AppTool["_meta"],
): AppTool => ({
  app: `app_${app}` as AppId,
  version,
  name: name as ToolName,
  description: name,
  inputSchema: {
    anyOf: [
      {
        type: "object",
        properties: {
          accountId: { type: "string", enum: accounts },
          input: { type: "object", properties: { boardId: { type: "string" } } },
        },
        required: ["accountId", "input"],
      },
    ],
  },
  ...(meta === undefined ? {} : { _meta: meta }),
});

const fakeBackend = (
  accounts: ReadonlyArray<string>,
  calls: Array<Call>,
  otherLoads: Effect.Effect<void>,
  listedAccounts: () => ReadonlyArray<string>,
): McpBackend<Error> => {
  const unused = Effect.die("not used by these tests");
  const ui = { ui: { resourceUri: page }, "openai/outputTemplate": page };
  const differing = {
    ...tool("other", "archive", accounts),
    inputSchema: {
      anyOf: accounts.concat("acc_z").map((id) => ({
        type: "object",
        properties: { accountId: { const: id }, input: { type: "object" } },
        required: ["accountId", "input"],
      })),
    },
  };
  const tools = (
    accounts: ReadonlyArray<string>,
  ): Readonly<Record<string, ReadonlyArray<AppTool>>> => ({
    app_boards: [
      tool("boards", "show_board", accounts, ui),
      tool("boards", "move_card", accounts, { ui: { resourceUri: page, visibility: ["app"] } }),
      tool("boards", "plain_tool", accounts),
      tool("boards", "shared_view", accounts, ui),
      tool("boards", "open", accounts, ui),
      tool("boards", "archive", accounts, ui),
      tool("boards", "search", accounts, ui),
    ],
    app_other: [
      tool("other", "shared_view", accounts, ui),
      tool("other", "open", accounts),
      differing,
    ],
    app_plain: [tool("plain", "unrelated", accounts), tool("plain", "show_board", accounts)],
  });
  return {
    listSkills: () => unused,
    bundleSkills: () => unused,
    readSkill: () => unused,
    authorizeElicitation: () => Effect.void,
    listApps: () => Effect.succeed(["boards", "other", "plain"].map(appOf)),
    listAccounts: () =>
      Effect.succeed({
        service: {
          cardinality: "many" as const,
          accounts: accounts.map((id) => ({ id: id as AccountId, label: id, description: null })),
        },
      }),
    listTools: ({ app, accounts: selected }) =>
      Effect.as(app === "app_other" ? otherLoads : Effect.void, {
        version,
        accounts: selected ?? { app: {} },
        items: tools(listedAccounts())[app] ?? [],
        routers: [],
      }),
    searchableTools: () => unused,
    searchTools: () => unused,
    callTool: ({ app, tool: name, input }): Effect.Effect<ToolCallResult> => {
      if (name === "move_card")
        return Effect.succeed({
          status: "approval-required",
          requestId: "apr_1" as ApprovalRequestId,
          invocation: {
            app,
            owner: "owner" as OwnerId,
            version,
            tool: name,
            kind: "mutation",
            input: input ?? null,
            accounts: { app: {} },
          },
          elicitation: {
            mode: "form",
            message: "Allow move_card?",
            requestedSchema: { type: "object", properties: {} },
          },
          expiresAt: 4_102_444_800_000,
        });
      calls.push({ app, tool: name, input });
      return Effect.succeed({
        status: "completed",
        value:
          name === "resources/read"
            ? {
                contents: [
                  {
                    uri: page,
                    mimeType: "text/html;profile=mcp-app",
                    text: "<p>board</p>",
                    _meta: { ui: { prefersBorder: true } },
                  },
                ],
              }
            : { content: [{ type: "text", text: "shown" }], structuredContent: { shown: true } },
      });
    },
    resumeInvocation: (request) =>
      Effect.sync(() => {
        calls.push({
          app: request.invocation.app,
          tool: request.invocation.tool,
          input: request.invocation.input,
        });
        return {
          status: "completed" as const,
          value: { content: [{ type: "text", text: "moved" }] },
        };
      }),
    findEventSubscription: () => Effect.succeed(null),
    subscribeEvent: () => unused,
    unsubscribeEvent: () => unused,
  };
};

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const messageOf = (line: string) =>
  record(Option.getOrUndefined(decodeJson(line.startsWith("data:") ? line.slice(5) : line)));

const server = (
  accounts: ReadonlyArray<string>,
  mode: ElicitationMode = "model",
  otherLoads: Effect.Effect<void> = Effect.void,
  unlistedUiApps?: ReadonlyArray<string>,
  listedAccounts: () => ReadonlyArray<string> = () => accounts,
) =>
  Effect.gen(function* () {
    const calls: Array<Call> = [];
    const host = yield* makeMcp({
      backend: fakeBackend(accounts, calls, otherLoads, listedAccounts),
      caller: Effect.map(Caller, (caller) => caller),
      mode: Effect.succeed(mode),
      instructions: "Test.",
      limits: {
        ...defaultMcpLimits,
        keepsAlive: false,
        ...(unlistedUiApps === undefined ? {} : { unlistedUiApps }),
      },
      annotateSkillRead: () => Effect.void,
    });
    let elicited = 0;
    let ids = 0;
    const connect = (
      caller: string,
      client: { readonly capabilities?: Message; readonly headers?: Record<string, string> } = {},
    ) =>
      Effect.gen(function* () {
        let session: Record<string, string> = {};
        const post = (
          body: Message,
          headers: Record<string, string> = {},
        ): Effect.Effect<Message> =>
          Effect.gen(function* () {
            const request = HttpServerRequest.fromWeb(
              new Request("http://mcp.test/mcp", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  accept: "application/json, text/event-stream",
                  ...client.headers,
                  ...headers,
                  ...session,
                },
                body: JSON.stringify(body),
              }),
            );
            let answer: Message = {};
            yield* HttpEffect.toHandled(
              host.http.pipe(Effect.provideService(Caller, caller)),
              (_request, response) =>
                Effect.gen(function* () {
                  const web = HttpServerResponse.toWeb(response, {
                    context: yield* Effect.context<never>(),
                  });
                  const opened = web.headers.get("mcp-session-id");
                  if (opened !== null)
                    session = { "mcp-session-id": opened, "mcp-protocol-version": "2025-06-18" };
                  const stream = web.body;
                  if (stream === null) return;
                  yield* Stream.fromReadableStream({
                    evaluate: () => stream,
                    onError: (cause) => cause,
                  }).pipe(
                    Stream.decodeText(),
                    Stream.splitLines,
                    Stream.map(messageOf),
                    Stream.takeUntil(
                      (message) => message["id"] === body["id"] && !message["method"],
                    ),
                    Stream.runForEach((message) => {
                      if (message["method"] === "elicitation/create") {
                        elicited += 1;
                        return post({
                          jsonrpc: "2.0",
                          id: message["id"],
                          result: { action: "accept", content: {} },
                        });
                      }
                      if (message["id"] === body["id"]) answer = message;
                      return Effect.void;
                    }),
                    Effect.orDie,
                  );
                }),
            ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
            return answer;
          });
        const request = (method: string, params: Message) => {
          ids += 1;
          return post({ jsonrpc: "2.0", id: ids, method, params });
        };
        yield* request("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: client.capabilities ?? {},
          clientInfo: { name: "host", version: "1" },
        });
        yield* post({ jsonrpc: "2.0", method: "notifications/initialized" });
        return {
          listing: (clock: ControlledClock) =>
            Effect.gen(function* () {
              const tracked = yield* clock.track("tools/list");
              return yield* post(
                { jsonrpc: "2.0", id: "listing", method: "tools/list", params: {} },
                { [requestHeader]: tracked.id },
              ).pipe(Effect.ensuring(tracked.done));
            }),
          tools: Effect.map(request("tools/list", {}), (answer) =>
            list(record(answer["result"])["tools"]).map(record),
          ),
          call: (name: string, args: Message) => request("tools/call", { name, arguments: args }),
          read: (uri: string) => request("resources/read", { uri }),
        };
      });
    return { calls, connect, elicited: () => elicited };
  });

tests(declarations, {
  "opt-in-lists-imported-ui": property(
    { header: Schema.Boolean },
    ({ header }) =>
      Effect.gen(function* () {
        const { calls, connect } = yield* server(["acc_a"]);
        const names = (tools: ReadonlyArray<Message>) =>
          tools.map((entry) => String(entry["name"])).toSorted();
        const plain = yield* connect("reader");
        expect(names(yield* plain.tools)).toEqual(generic);
        expect((yield* plain.call("show_board", {}))["result"]).not.toMatchObject({
          structuredContent: { shown: true },
        });
        expect((yield* plain.read(boardsPage))["error"]).toBeDefined();
        expect(calls).toEqual([]);

        const host = yield* connect(
          "reader",
          header
            ? { headers: { "x-executor-mcp-apps": "1" } }
            : { capabilities: { extensions: extension } },
        );
        const tools = yield* host.tools;
        expect(names(tools)).toEqual([...generic, "move_card", "show_board"].toSorted());
        const shown = tools.find((entry) => entry["name"] === "show_board");
        expect(shown?.["_meta"]).toEqual({
          ui: { resourceUri: boardsPage },
          "openai/outputTemplate": boardsPage,
        });
        expect(shown?.["inputSchema"]).toEqual({
          type: "object",
          properties: { boardId: { type: "string" } },
        });
        for (const name of generic)
          expect(tools.find((entry) => entry["name"] === name)?.["_meta"], name).toMatchObject({
            ui: { visibility: ["model"] },
          });
        expect(record((yield* host.read(boardsPage))["result"])["contents"]).toEqual([
          {
            uri: boardsPage,
            mimeType: "text/html;profile=mcp-app",
            text: "<p>board</p>",
            _meta: { ui: { prefersBorder: true } },
          },
        ]);
        const read = calls.length;
        const other = "ui://boards/ui%3A%2F%2Ffixture%2Fsecret.html";
        expect((yield* host.read(other))["error"]).toBeDefined();
        expect(calls).toHaveLength(read);
        // Two apps with UI tools have these, and Executor cannot tell whose view calls one. The other
        // app's `archive` cannot be served itself, but its view can still call it.
        yield* host.call("open", {});
        yield* host.call("archive", {});
        expect(calls).toHaveLength(read);
      }),
    { runs: 4 },
  ),
  "calls-and-pages-keep-account": property(
    { second: Schema.Boolean },
    ({ second }) =>
      Effect.gen(function* () {
        const { calls, connect } = yield* server(["acc_a", "acc_b"]);
        const chosen = second ? "acc_b" : "acc_a";
        const options = { capabilities: { extensions: extension } };
        const host = yield* connect("reader", options);
        const shown = (yield* host.tools).find((entry) => entry["name"] === "show_board");
        expect(
          record(record(shown?.["inputSchema"])["properties"])["executorAccount"],
        ).toMatchObject({ enum: ["acc_a", "acc_b"] });
        const answer = yield* host.call("show_board", { boardId: "b", executorAccount: chosen });
        expect(answer["result"]).toMatchObject({ structuredContent: { shown: true } });
        yield* host.call("plain_tool", {});
        yield* host.read(boardsPage);
        const stranger = yield* connect("stranger", options);
        yield* stranger.call("plain_tool", {});
        const app = "app_boards";
        expect(calls).toEqual([
          { app, tool: "show_board", input: { accountId: chosen, input: { boardId: "b" } } },
          { app, tool: "plain_tool", input: { accountId: chosen, input: {} } },
          { app, tool: "resources/read", input: { accountId: chosen, input: { uri: page } } },
          { app, tool: "plain_tool", input: { accountId: "acc_a", input: {} } },
        ]);
      }),
    { runs: 4 },
  ),
  "unavailable-account-is-refused": property(
    { named: Schema.Boolean },
    ({ named }) =>
      Effect.gen(function* () {
        let listed: ReadonlyArray<string> = ["acc_a", "acc_b"];
        const { calls, connect } = yield* server(
          ["acc_a", "acc_b"],
          "model",
          Effect.void,
          [],
          () => listed,
        );
        const host = yield* connect("reader", { capabilities: { extensions: extension } });
        yield* host.call("show_board", { executorAccount: "acc_b" });
        listed = ["acc_a"];
        const opened = calls.length;
        const refused = yield* host.call("plain_tool", named ? { executorAccount: "acc_b" } : {});
        expect(refused["result"]).toMatchObject({ isError: true });
        expect((yield* host.read(boardsPage))["error"]).toBeDefined();
        expect(calls).toHaveLength(opened);
        yield* host.call("plain_tool", { executorAccount: "acc_a" });
        expect(calls.slice(opened)).toEqual([
          { app: "app_boards", tool: "plain_tool", input: { accountId: "acc_a", input: {} } },
        ]);
      }),
    { runs: 4 },
  ),
  "approval-never-skipped": property(
    { asks: Schema.Boolean, automatic: Schema.Boolean },
    ({ asks, automatic }) =>
      Effect.gen(function* () {
        const { calls, connect, elicited } = yield* server(
          ["acc_a"],
          automatic ? "automatic" : "model",
        );
        const host = yield* connect("reader", {
          capabilities: { extensions: extension, ...(asks ? { elicitation: { form: {} } } : {}) },
        });
        const answer = record((yield* host.call("move_card", {}))["result"]);
        expect(answer["isError"] === true).toBe(!asks);
        expect(elicited()).toBe(asks ? 1 : 0);
        expect(calls.map((call) => call.tool)).toEqual(asks ? ["move_card"] : []);
      }),
    { runs: 6 },
  ),
  "slow-app-never-shortens-list": property(
    { answers: Schema.Boolean },
    ({ answers }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const gate = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          const { connect } = yield* server(["acc_a"], "model", Deferred.await(gate));
          const host = yield* connect("reader", { capabilities: { extensions: extension } });
          const listing = yield* clock.fork(host.listing(clock));
          yield* clock.advance(30_000);
          if (answers) yield* Deferred.succeed(gate, undefined);
          else yield* clock.advance(20_000);
          const answer = yield* Fiber.join(listing);
          const names = list(record(answer["result"])["tools"]).map(
            (entry) => record(entry)["name"],
          );
          expect(names.toSorted()).toEqual(
            answers ? [...generic, "move_card", "show_board"].toSorted() : [],
          );
          expect(answer["error"] === undefined).toBe(answers);
        }).pipe(Effect.provideService(Clock.Clock, clock.clock));
      }),
    { runs: 4 },
  ),
  "unlisted-app-stays-callable": property(
    { unlisted: Schema.Boolean },
    ({ unlisted }) =>
      Effect.gen(function* () {
        const { calls, connect } = yield* server(
          ["acc_a"],
          "model",
          Effect.void,
          unlisted ? ["boards"] : [],
        );
        const host = yield* connect("reader", { capabilities: { extensions: extension } });
        const names = (yield* host.tools).map((entry) => String(entry["name"])).toSorted();
        expect(names).toEqual(
          [...generic, ...(unlisted ? ["shared_view"] : ["move_card", "show_board"])].toSorted(),
        );
        const input = { accountId: "acc_a", input: { boardId: "b" } };
        yield* host.call("call", { calls: { path: "boards.show_board", input } });
        expect(calls).toEqual([{ app: "app_boards", tool: "show_board", input }]);
      }),
    { runs: 4 },
  ),
});

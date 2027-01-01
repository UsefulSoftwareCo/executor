import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import type {
  AccountId,
  AppId,
  AppSlug,
  ApprovalRequestId,
  OwnerId,
  Tool as AppTool,
  ToolCallResult,
  ToolName,
  ToolSearchListing,
  VersionId,
} from "@executor-js/sdk/core";
import { Context, Effect, Option, Predicate, Schema, Stream } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  CallTool,
  defaultMcpLimits,
  type ElicitationMode,
  makeMcp,
  SearchTool,
  type McpBackend,
  type ToolMode,
} from "../src/index.ts";
import { answeredAfterFortySeconds, unansweredForAnHour } from "../testing/unanswered-read.ts";
import declarations from "./tool-surface.verifies.ts";

interface FakeTool {
  readonly name: string;
  readonly approval: boolean;
}

interface FakeApp {
  readonly slug: string;
  readonly name: string;
  readonly accounts: ReadonlyArray<string>;
  readonly tools: ReadonlyArray<FakeTool>;
}

const legacyInstructions = "# Executor\n\nThe host's own instructions.";
const genericTools = ["skills", "search", "describe", "call", "execute", "resume"];
const farFuture = 4_102_444_800_000;

const Grant = Context.Reference<ReadonlyArray<FakeApp>>("test/mcp-tool-surface/Grant", {
  defaultValue: () => [],
});
const Mode = Context.Reference<ToolMode>("test/mcp-tool-surface/Mode", {
  defaultValue: () => "optimized",
});
const Reads = Context.Reference<Map<string, number> | undefined>("test/mcp-tool-surface/Reads", {
  defaultValue: () => undefined,
});
const Elicit = Context.Reference<ElicitationMode>("test/mcp-tool-surface/Elicit", {
  defaultValue: () => "model",
});
const AppsDown = Context.Reference<boolean>("test/mcp-tool-surface/AppsDown", {
  defaultValue: () => false,
});

const accountAnswers = [
  "takes",
  "takes, after a freeze",
  "takes none",
  "unknown",
  "fails",
  "never answers",
] as const;
const AccountAnswer = Context.Reference<(typeof accountAnswers)[number]>(
  "test/mcp-tool-surface/AccountAnswer",
  { defaultValue: () => "unknown" },
);

const appId = (slug: string) => `app_${slug}` as AppId;
const versionId = (slug: string) => `dpl_${slug}` as VersionId;
const slugOf = (app: string) => app.slice("app_".length);

const looseSchema = (name: string) => /^op_\d*4$/u.test(name);

const sdkTool = (app: FakeApp, tool: FakeTool): AppTool => ({
  app: appId(app.slug),
  version: versionId(app.slug),
  name: tool.name as ToolName,
  description: `${tool.name} on ${app.name}.\nMore detail.`,
  inputSchema: looseSchema(tool.name)
    ? {
        type: "object",
        properties: { query: { type: "string" }, flag: true, broken: "text" },
        $defs: { query: { type: "string" } },
        required: "query",
        additionalProperties: false,
        oneOf: [{ required: ["query"] }],
        "x-mcp-header": "Query",
      }
    : {
        type: "object",
        properties: { query: { type: "string" }, limit: { type: "number" } },
        required: ["query"],
      },
  readOnly: !tool.approval,
});

const listed = (app: FakeApp) => ({
  id: appId(app.slug),
  slug: app.slug as AppSlug,
  name: app.name,
  activeVersion: versionId(app.slug),
});

const builtin = {
  id: appId("executor"),
  slug: "executor" as AppSlug,
  name: "Executor",
  activeVersion: versionId("executor"),
};

interface InFlight {
  now: number;
  peak: number;
}
const Concurrent = Context.Reference<InFlight | undefined>("test/mcp-tool-surface/Concurrent", {
  defaultValue: () => undefined,
});
const catalogReads = new Set(["listApps", "listAccounts", "searchableTools", "searchTools"]);

const tracked = (name: string, read: Effect.Effect<unknown>) =>
  Effect.flatMap(Concurrent, (inFlight) =>
    inFlight === undefined || !catalogReads.has(name)
      ? read
      : Effect.sync(() => {
          inFlight.now += 1;
          inFlight.peak = Math.max(inFlight.peak, inFlight.now);
        }).pipe(
          Effect.andThen(Effect.yieldNow),
          Effect.andThen(read),
          Effect.ensuring(Effect.sync(() => (inFlight.now -= 1))),
        ),
  );

const counted = (backend: McpBackend<Error>): McpBackend<Error> =>
  Object.fromEntries(
    Object.entries(backend).map(([name, method]) => [
      name,
      typeof method === "function"
        ? (...args: ReadonlyArray<unknown>) =>
            Effect.flatMap(Reads, (reads) => {
              reads?.set(name, (reads.get(name) ?? 0) + 1);
              return tracked(
                name,
                (method as (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>)(...args),
              );
            })
        : method,
    ]),
  ) as unknown as McpBackend<Error>;
const calledFrom: Array<string | undefined> = [];
const accountAnswer = (answer: (typeof accountAnswers)[number]) => {
  if (answer === "fails") return Effect.fail(new Error("The search index is unavailable."));
  if (answer === "never answers") return unansweredForAnHour;
  return Effect.as(answer === "takes, after a freeze" ? answeredAfterFortySeconds : Effect.void, {
    items: [],
    remaining: 0,
    missing: [],
    ...(answer === "unknown"
      ? {}
      : { lists: answer.startsWith("takes,") || answer === "takes" ? [0] : [] }),
  });
};

const fakeBackend = (): McpBackend<Error> => {
  let approvals = 0;
  const find = (app: string) =>
    Effect.map(Grant, (apps) => apps.find((candidate) => candidate.slug === slugOf(app)));
  const unused = Effect.die("not used by these tests");
  return {
    listSkills: () => unused,
    bundleSkills: () => unused,
    readSkill: () => unused,
    openSkill: () => unused,
    authorizeElicitation: () => Effect.void,
    listApps: () =>
      Effect.flatMap(AppsDown, (down) =>
        down
          ? Effect.fail(new Error("The app list is unavailable."))
          : Effect.map(Grant, (apps) => [builtin, ...apps.map(listed)]),
      ),
    listAccounts: ({ app }) =>
      Effect.map(find(app), (found) =>
        found === undefined || found.accounts.length === 0
          ? {}
          : {
              main: {
                cardinality: "many" as const,
                accounts: found.accounts.map((label, index) => ({
                  id: `acc_${index}` as AccountId,
                  label,
                  description: null,
                })),
              },
            },
      ),
    listTools: ({ app, accounts }) =>
      Effect.map(find(app), (found) => ({
        version: versionId(slugOf(app)),
        accounts: accounts ?? { app: {} },
        items: found === undefined ? [] : found.tools.map((tool) => sdkTool(found, tool)),
        routers: [],
      })),
    searchableTools: ({ app, accounts }) =>
      Effect.succeed({
        listing: `listing_${slugOf(app)}` as ToolSearchListing,
        version: versionId(slugOf(app)),
        accounts: accounts ?? { app: {} },
        routers: [],
      }),
    searchTools: ({ targets, query, offset, limit, outline, takesAccount }) =>
      Effect.gen(function* () {
        if (takesAccount === true) return yield* accountAnswer(yield* AccountAnswer);
        const apps = yield* Grant;
        if (outline !== undefined) {
          const listed = targets.map((target) => {
            const app = apps.find((candidate) => candidate.slug === slugOf(target.app));
            return app === undefined
              ? []
              : app.tools
                  .map((tool) => sdkTool(app, tool))
                  .toSorted((left, right) => (left.name < right.name ? -1 : 1));
          });
          const unlisted = listed.map((tools) => Math.max(0, tools.length - outline.tools));
          return {
            items: listed.flatMap((tools, target) =>
              tools.slice(0, outline.tools).map((tool, index) => ({
                target,
                also: [],
                tool: index < outline.described ? tool : { ...tool, inputSchema: {} },
              })),
            ),
            remaining: unlisted.reduce((sum, count) => sum + count, 0),
            missing: [],
            unlisted,
          };
        }
        const words = query
          .toLowerCase()
          .split(/\s+/u)
          .filter((word) => word !== "");
        const ranked = targets.flatMap((target, index) => {
          const app = apps.find((candidate) => candidate.slug === slugOf(target.app));
          return app === undefined
            ? []
            : app.tools
                .map((tool) => sdkTool(app, tool))
                .filter(
                  ({ name }) =>
                    target.below === undefined ||
                    name === target.below ||
                    name.startsWith(`${target.below}.`),
                )
                .filter((tool) =>
                  words.every((word) =>
                    `${app.slug} ${tool.name} ${tool.description}`.toLowerCase().includes(word),
                  ),
                )
                .toSorted((left, right) => (left.name < right.name ? -1 : 1))
                .map((tool) => ({ target: index, also: [], tool }));
        });
        const items = ranked.slice(offset, offset + limit);
        return {
          items,
          remaining: Math.max(0, ranked.length - offset - items.length),
          missing: [],
        };
      }),
    hintAppBySlug: (slug) =>
      Effect.map(Grant, (apps) => {
        const found = apps.find((candidate) => candidate.slug === slug);
        return found === undefined ? undefined : listed(found);
      }),
    callTool: ({ app, tool, input }, options) =>
      Effect.flatMap(find(app), (found): Effect.Effect<ToolCallResult, Error> => {
        calledFrom.push(options?.callerSession);
        const named = found?.tools.find((candidate) => candidate.name === tool);
        if (found === undefined || named === undefined)
          return Effect.fail(new Error(`No tool ${tool} in ${app}`));
        const ask = options?.elicitation;
        if (Predicate.isReadonlyObject(input) && input["query"] === "ask" && ask !== undefined)
          return ask(
            {
              mode: "form",
              message: `Which ${tool}?`,
              requestedSchema: { type: "object", properties: { pick: { type: "string" } } },
            },
            new AbortController().signal,
          ).pipe(
            Effect.map((response): ToolCallResult => ({
              status: "completed",
              value: { tool, asked: response.action },
            })),
            Effect.mapError(() => new Error(`${tool} could not ask for input.`)),
          );
        if (!named.approval)
          return Effect.succeed({
            status: "completed",
            value: {
              app: found.slug,
              tool,
              input: input ?? null,
              ...(Predicate.isReadonlyObject(input) && input["query"] === "image"
                ? { image: { type: "image", mimeType: "image/png", data: "aGk=" } }
                : {}),
            },
          });
        approvals += 1;
        return Effect.succeed({
          status: "approval-required",
          requestId: `apr_${approvals}` as ApprovalRequestId,
          invocation: {
            app,
            owner: "owner" as OwnerId,
            version: versionId(found.slug),
            tool,
            kind: "mutation",
            input: input ?? null,
            accounts: { app: {} },
          },
          elicitation: {
            mode: "form",
            message: `Allow ${tool}?`,
            requestedSchema: { type: "object", properties: {} },
          },
          expiresAt: farFuture,
        });
      }),
    resumeInvocation: (request, response, options) =>
      Effect.sync(() => {
        calledFrom.push(options?.callerSession);
      }).pipe(
        Effect.as(
          response.action === "accept"
            ? {
                status: "completed" as const,
                value: {
                  approved: true,
                  tool: request.invocation.tool,
                  input: request.invocation.input,
                },
              }
            : { status: "denied" as const, requestId: request.requestId },
        ),
      ),
    findEventSubscription: () => Effect.succeed(null),
    subscribeEvent: () => unused,
    unsubscribeEvent: () => unused,
    nativeApps: {
      declared: Effect.succeed([]),
      visible: Effect.succeed(new Set<string>()),
      served: Effect.succeed([]),
      resources: Effect.succeed([]),
      resourceTemplates: Effect.succeed([]),
      prompts: Effect.succeed([]),
      readPage: () => unused,
      readResource: () => unused,
      getPrompt: () => unused,
      complete: () => unused,
    },
  };
};

const JsonText = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownOption(JsonText);

type Message = Readonly<Record<string, unknown>>;

const messagesOf = (text: string): ReadonlyArray<Message> =>
  text
    .split("\n")
    .map((line) => (line.startsWith("data:") ? line.slice("data:".length).trim() : line.trim()))
    .flatMap((line) => {
      const decoded = decodeJson(line);
      if (Option.isNone(decoded)) return [];
      const value = decoded.value;
      if (Array.isArray(value)) return value.filter(Predicate.isReadonlyObject);
      return Predicate.isReadonlyObject(value) ? [value] : [];
    });

const record = (value: unknown): Message => (Predicate.isReadonlyObject(value) ? value : {});
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");

interface ListedTool {
  readonly raw: Message;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Message;
}

interface ListedPage {
  readonly error: unknown;
  readonly tools: ReadonlyArray<ListedTool>;
  readonly next: string | undefined;
}

const listedTool = (tool: unknown): ListedTool => ({
  raw: record(tool),
  name: text(record(tool)["name"]),
  title: text(record(tool)["title"] ?? record(record(tool)["annotations"])["title"]),
  description: text(record(tool)["description"]),
  inputSchema: record(record(tool)["inputSchema"]),
});

const pageOf = (message: Message): ListedPage => {
  const result = record(message["result"]);
  return {
    error: message["error"],
    tools: list(result["tools"]).map(listedTool),
    next: typeof result["nextCursor"] === "string" ? result["nextCursor"] : undefined,
  };
};

const maxPages = 200;

interface Sent {
  readonly elicit?: ElicitationMode;
  readonly appsDown?: boolean;
  readonly accountAnswer?: (typeof accountAnswers)[number];
}

interface ConnectOptions extends Sent {
  readonly protocolHeader?: boolean;
  readonly capabilities?: Message;
}

const approvalHost = "https://approve.test";

const server = Effect.gen(function* () {
  const host = yield* makeMcp({
    backend: counted(fakeBackend()),
    caller: Effect.succeed("test"),
    mode: Effect.map(Elicit, (mode) => mode),
    toolMode: Effect.map(Mode, (mode) => mode),
    instructions: legacyInstructions,
    limits: defaultMcpLimits,
    annotateSkillRead: () => Effect.void,
    browser: {
      url: ({ sessionId, requestId }) =>
        Effect.succeed(`${approvalHost}/${sessionId}/${requestId}`),
      pollMs: 20,
    },
  });
  let ids = 0;
  const send = (
    grant: ReadonlyArray<FakeApp>,
    mode: ToolMode,
    body: Message | ReadonlyArray<Message>,
    headers: Readonly<Record<string, string>>,
    sent: Sent,
  ) =>
    Effect.gen(function* () {
      const request = HttpServerRequest.fromWeb(
        new Request("http://mcp.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...headers,
          },
          body: JSON.stringify(body),
        }),
      );
      const answered = { status: 0, session: undefined as string | undefined, text: "" };
      yield* HttpEffect.toHandled(
        host.http.pipe(
          Effect.provideService(Grant, grant),
          Effect.provideService(Mode, mode),
          Effect.provideService(Elicit, sent.elicit ?? "model"),
          Effect.provideService(AppsDown, sent.appsDown ?? false),
          Effect.provideService(AccountAnswer, sent.accountAnswer ?? "unknown"),
        ),
        (_request, response) =>
          Effect.gen(function* () {
            const web = HttpServerResponse.toWeb(response, {
              context: yield* Effect.context<never>(),
            });
            answered.status = web.status;
            answered.text = yield* Effect.promise(() => web.text());
            answered.session = web.headers.get("mcp-session-id") ?? undefined;
          }),
      ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
      return {
        status: answered.status,
        session: answered.session,
        messages: messagesOf(answered.text),
      };
    });
  const connect = (
    grant: ReadonlyArray<FakeApp>,
    mode: ToolMode,
    client: string,
    protocol = "2025-06-18",
    options: ConnectOptions = {},
  ) =>
    Effect.gen(function* () {
      const opened = yield* send(
        grant,
        mode,
        {
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: protocol,
            capabilities: options.capabilities ?? {},
            clientInfo: { name: client, version: "1" },
          },
        },
        {},
        options,
      );
      const session = opened.session ?? "";
      const headers = {
        "mcp-session-id": session,
        ...(options.protocolHeader === false ? {} : { "mcp-protocol-version": protocol }),
      };
      yield* send(
        grant,
        mode,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        headers,
        options,
      );
      const instructions = text(
        record(opened.messages.find((m) => m["id"] === 0)?.["result"])["instructions"],
      );
      const request = (
        method: string,
        params: Message,
        now: Partial<Sent> & { readonly grant?: ReadonlyArray<FakeApp> } = {},
      ) =>
        Effect.gen(function* () {
          ids += 1;
          const id = ids;
          const answered = yield* send(
            now.grant ?? grant,
            mode,
            { jsonrpc: "2.0", id, method, params },
            headers,
            { ...options, ...now },
          );
          return answered.messages.find((message) => message["id"] === id) ?? {};
        });
      const batch = (calls: ReadonlyArray<{ readonly method: string; readonly params: Message }>) =>
        Effect.gen(function* () {
          const sent = calls.map((call) => {
            ids += 1;
            return { jsonrpc: "2.0", id: ids, method: call.method, params: call.params };
          });
          const answered = yield* send(grant, mode, sent, headers, options);
          return sent.map(
            (entry) => answered.messages.find((message) => message["id"] === entry.id) ?? {},
          );
        });
      const page = (cursor?: string, now: Parameters<typeof request>[2] = {}) =>
        Effect.map(request("tools/list", cursor === undefined ? {} : { cursor }, now), pageOf);
      const pagesFrom = (
        cursor: string | undefined,
        collected: ReadonlyArray<ListedPage>,
      ): Effect.Effect<ReadonlyArray<ListedPage>> =>
        Effect.flatMap(page(cursor), (next) => {
          const all = [...collected, next];
          if (next.next === undefined) return Effect.succeed(all);
          expect(all.length).toBeLessThan(maxPages);
          return pagesFrom(next.next, all);
        });
      const pages = pagesFrom(undefined, []);
      const tools = Effect.map(pages, (collected) => collected.flatMap((entry) => entry.tools));
      const call = (name: string, args: Message, now: Parameters<typeof request>[2] = {}) =>
        Effect.map(request("tools/call", { name, arguments: args }, now), (message) => ({
          error: message["error"],
          result: record(message["result"]),
          structured: record(record(message["result"])["structuredContent"]),
        }));
      const callAnswering = (name: string, args: Message, answer: Message) =>
        Effect.gen(function* () {
          ids += 1;
          const id = ids;
          const request = HttpServerRequest.fromWeb(
            new Request("http://mcp.test/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                ...headers,
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id,
                method: "tools/call",
                params: { name, arguments: args },
              }),
            }),
          );
          const seen = { final: {} as Message, elicited: 0 };
          yield* HttpEffect.toHandled(
            host.http.pipe(
              Effect.provideService(Grant, grant),
              Effect.provideService(Mode, mode),
              Effect.provideService(Elicit, options.elicit ?? "model"),
            ),
            (_request, response) =>
              Effect.gen(function* () {
                const web = HttpServerResponse.toWeb(response, {
                  context: yield* Effect.context<never>(),
                });
                const body = web.body;
                if (body === null) return;
                yield* Stream.fromReadableStream({
                  evaluate: () => body,
                  onError: (cause) => cause,
                }).pipe(
                  Stream.decodeText(),
                  Stream.splitLines,
                  Stream.flatMap((line) => Stream.fromIterable(messagesOf(line))),
                  Stream.takeUntil(
                    (message) => message["method"] === undefined && message["id"] === id,
                  ),
                  Stream.runForEach((message) => {
                    if (message["method"] === "elicitation/create") {
                      seen.elicited += 1;
                      return send(
                        grant,
                        mode,
                        { jsonrpc: "2.0", id: message["id"], result: answer },
                        headers,
                        options,
                      );
                    }
                    if (message["method"] === undefined && message["id"] === id)
                      seen.final = message;
                    return Effect.void;
                  }),
                  Effect.orDie,
                );
              }),
          ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
          return {
            elicited: seen.elicited,
            error: seen.final["error"],
            result: record(seen.final["result"]),
            structured: record(record(seen.final["result"])["structuredContent"]),
          };
        });
      return { session, instructions, tools, pages, page, batch, call, callAnswering };
    });
  const stateless = (
    grant: ReadonlyArray<FakeApp>,
    mode: ToolMode,
    client: string,
    method: string,
    params: Message,
    headers: Readonly<Record<string, string>>,
  ) =>
    Effect.gen(function* () {
      ids += 1;
      const id = ids;
      const answered = yield* send(
        grant,
        mode,
        {
          jsonrpc: "2.0",
          id,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: client, version: "1" },
            },
          },
        },
        { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...headers },
        {},
      );
      const message = answered.messages.find((entry) => entry["id"] === id) ?? {};
      return {
        status: answered.status,
        error: message["error"],
        result: record(message["result"]),
      };
    });
  const statelessCall = (
    grant: ReadonlyArray<FakeApp>,
    mode: ToolMode,
    client: string,
    name: string,
    args: Message,
    header: string = name,
  ) =>
    Effect.map(
      stateless(
        grant,
        mode,
        client,
        "tools/call",
        { name, arguments: args },
        { "mcp-name": header },
      ),
      (answered) => ({
        status: answered.status,
        error: answered.error,
        structured: record(answered.result["structuredContent"]),
      }),
    );
  const discover = (grant: ReadonlyArray<FakeApp>, mode: ToolMode, client: string) =>
    Effect.map(stateless(grant, mode, client, "server/discover", {}, {}), (answered) =>
      text(answered.result["instructions"]),
    );
  return { connect, statelessCall, discover, approvals: host.approvals };
});

const slugPool = [
  "gmail",
  "slack",
  "linear",
  "git-hub",
  "call",
  "execute",
  "describe",
  "skills",
  "resume",
  "call-app",
  "google-drive",
  "notion",
  "jira",
  "zendesk",
  "hub-spot",
  "figma",
  "stripe",
  "sentry",
  "datadog",
  "asana",
  "box",
  "dropbox",
  "airtable",
  "calendar",
  "monday",
];

const makeApps = (counts: ReadonlyArray<number>, offset: number, approvalEvery = 0) =>
  counts.map((count, index): FakeApp => {
    const pooled = slugPool[(index + offset) % slugPool.length] ?? "app";
    const round = Math.floor((index + offset) / slugPool.length);
    const slug = round === 0 ? pooled : `${pooled}-${round}`;
    return {
      slug,
      name: `${slug.replace(/-/gu, " ")} workspace`,
      accounts: index % 3 === 0 ? [] : [`${slug}@team.test`, ...(index % 3 === 2 ? ["ops"] : [])],
      tools: Array.from({ length: count }, (_, position) => ({
        name:
          position === 0 ? "list" : position % 4 === 3 ? `items.op_${position}` : `op_${position}`,
        approval: approvalEvery > 0 && position % approvalEvery === 0,
      })),
    };
  });

const sortedSlugs = (apps: ReadonlyArray<FakeApp>) => apps.map((app) => app.slug).toSorted();

const families = [
  "claude-code",
  "Codex",
  "Antigravity",
  "Cursor",
  "Claude Desktop",
  "some agent",
] as const;

const ToolCounts = (minimum: number, maximum: number) =>
  Schema.Struct({
    size: Schema.Int.check(Schema.isBetween({ minimum, maximum })),
    tools: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 }))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(5),
    ),
  });
const countsOf = (generated: { readonly size: number; readonly tools: ReadonlyArray<number> }) =>
  Array.from(
    { length: generated.size },
    (_, index) => generated.tools[index % generated.tools.length] ?? 0,
  );
const Offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 40 }));
const Family = Schema.Literals(families);
const toolName = /^[a-zA-Z0-9_]{1,64}$/u;

const readsGrant = makeApps([3, 5, 2, 30, 1], 0);
const readsInFlightPerRequest = 8;
const cutGrant = makeApps(
  Array.from({ length: 12 }, () => 900),
  0,
);
const aheadOfCut: Readonly<Record<string, number>> = {
  listAccounts: 7,
  searchableTools: 7,
  searchTools: 1,
};
const readsBeforeReadingAhead: ReadonlyArray<Readonly<Record<string, number>>> = [
  { listAccounts: 3, searchTools: 25, searchableTools: 3 },
  { listAccounts: 4, searchTools: 25, searchableTools: 4 },
];

const readsBeforeToolSource: Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>
> = {
  "legacy/Codex": {
    initialize: {},
    "tools/list": {},
    "tools/call surfaced": {},
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": {},
  },
  "legacy/executor-cli": {
    initialize: {},
    "tools/list": {},
    "tools/call surfaced": {},
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": {},
  },
  "optimized/Codex": {
    initialize: { listAccounts: 5, listApps: 1 },
    "tools/list": { listAccounts: 5, listApps: 1, searchTools: 1, searchableTools: 5 },
    "tools/call surfaced": { callTool: 1, hintAppBySlug: 1, listApps: 1 },
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": { listApps: 1 },
  },
  "optimized/executor-cli": {
    initialize: { listApps: 1 },
    "tools/list": { listApps: 1 },
    "tools/call surfaced": { listApps: 1 },
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": { listApps: 1 },
  },
  "per-app/Codex": {
    initialize: { listAccounts: 5, listApps: 1 },
    "tools/list": { listAccounts: 5, listApps: 1, searchTools: 1, searchableTools: 5 },
    "tools/call surfaced": { callTool: 1, hintAppBySlug: 1, listApps: 1 },
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": { listApps: 1 },
  },
  "per-app/executor-cli": {
    initialize: { listAccounts: 5, listApps: 1 },
    "tools/list": { listAccounts: 5, listApps: 1, searchTools: 1, searchableTools: 5 },
    "tools/call surfaced": { callTool: 1, hintAppBySlug: 1, listApps: 1 },
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": { listApps: 1 },
  },
  "all-tools/Codex": {
    initialize: { listAccounts: 5, listApps: 1 },
    "tools/list": { listAccounts: 5, listApps: 1, searchTools: 5, searchableTools: 5 },
    "tools/call surfaced": {
      callTool: 1,
      hintAppBySlug: 1,
      listAccounts: 1,
      listApps: 1,
      searchTools: 1,
      searchableTools: 1,
    },
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": { listApps: 1 },
  },
  "all-tools/executor-cli": {
    initialize: { listAccounts: 5, listApps: 1 },
    "tools/list": { listAccounts: 5, listApps: 1, searchTools: 5, searchableTools: 5 },
    "tools/call surfaced": {
      callTool: 1,
      hintAppBySlug: 1,
      listAccounts: 1,
      listApps: 1,
      searchTools: 1,
      searchableTools: 1,
    },
    "tools/call search": { listAccounts: 6, listApps: 1, searchTools: 1, searchableTools: 6 },
    "tools/call unknown": { listApps: 1 },
  },
};

tests(declarations, {
  "legacy-surface-unchanged": property(
    {
      scenario: Schema.Literals(["legacy-mode", "cli-optimized", "no-apps", "apps-down"]),
      counts: ToolCounts(1, 16),
      offset: Offset,
      mode: Schema.Literals(["optimized", "per-app", "all-tools", "legacy"]),
      family: Family,
      cliName: Schema.Boolean,
    },
    ({ scenario, counts, offset, mode, family, cliName }) =>
      Effect.gen(function* () {
        const { connect, discover } = yield* server;
        const grant = scenario === "no-apps" ? [] : makeApps(countsOf(counts), offset);
        const chosen: ToolMode =
          scenario === "legacy-mode"
            ? "legacy"
            : scenario === "cli-optimized"
              ? "optimized"
              : scenario === "apps-down" && mode === "legacy"
                ? "all-tools"
                : mode;
        const client =
          scenario === "cli-optimized" ? (cliName ? "executor-cli" : "Executor CLI") : family;
        const appsDown = scenario === "apps-down";
        const session = yield* connect(grant, chosen, client, "2025-06-18", { appsDown });
        expect(session.instructions).toBe(legacyInstructions);
        if (!appsDown) expect(yield* discover(grant, chosen, client)).toBe(legacyInstructions);
        const tools = yield* session.tools;
        expect(tools.map((tool) => tool.name)).toEqual(genericTools);
        expect(tools.find((tool) => tool.name === "search")?.description).toBe(
          SearchTool.description,
        );
        expect(tools.find((tool) => tool.name === "call")?.description).toBe(CallTool.description);
        const router = grant[0]?.slug.replace(/-/gu, "_");
        if (router !== undefined) {
          const called = yield* session.call(
            genericTools.includes(router) ? `${router}_app` : router,
            {},
          );
          expect(called.error).toBeDefined();
        }
      }),
  ),
  "tools-follow-mode-and-client": property(
    {
      counts: ToolCounts(1, 20),
      offset: Offset,
      mode: Schema.Literals(["optimized", "per-app", "all-tools"]),
      family: Family,
      scale: Schema.Literals([1, 40]),
      protocol: Schema.Literals(["2025-06-18", "2025-03-26"]),
      protocolHeader: Schema.Boolean,
    },
    ({ counts, offset, mode, family, scale, protocol, protocolHeader }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const sized = countsOf(counts).map((count) => count * scale);
        const grant = makeApps(scale === 1 ? sized : sized.slice(0, 6), offset);
        const session = yield* connect(grant, mode, family, protocol, { protocolHeader });
        const pages = yield* session.pages;
        const tools = pages.flatMap((page) => page.tools);
        const names = tools.map((tool) => tool.name);
        expect(new Set(names).size).toBe(names.length);
        for (const name of names) expect(name).toMatch(toolName);
        expect(names.filter((name) => genericTools.includes(name))).toEqual(genericTools);
        const added = tools.filter((tool) => !genericTools.includes(tool.name));
        const firstPage = pages[0]?.tools ?? [];
        const firstGeneric = firstPage.findIndex((tool) => genericTools.includes(tool.name));
        expect(
          firstPage.slice(firstGeneric).every((tool) => genericTools.includes(tool.name)),
        ).toBe(true);
        for (const tool of added) {
          const annotations = record(tool.raw["annotations"]);
          if (protocol === "2025-03-26") {
            expect(Object.keys(tool.raw)).not.toContain("title");
            expect(Object.keys(tool.raw)).not.toContain("_meta");
            expect(annotations["title"]).toBe(tool.title);
          } else {
            expect(tool.raw["title"]).toBe(tool.title);
            expect(record(tool.raw["_meta"])["anthropic/maxResultSizeChars"]).toBe(500_000);
          }
          expect(annotations["openWorldHint"]).toBe(true);
        }
        const slugs = sortedSlugs(grant);
        const search = tools.find((tool) => tool.name === "search")?.description ?? "";
        const call = tools.find((tool) => tool.name === "call")?.description ?? "";
        if (mode === "all-tools") {
          const expected = grant.flatMap((app) =>
            app.tools.map((tool) => `${app.slug}\0${tool.name}`),
          );
          const described = added.map((tool) => {
            const app = grant.find((candidate) =>
              tool.description.startsWith(`Live ${candidate.name} (${candidate.slug}). `),
            );
            return `${app?.slug ?? ""}\0${/^(\S+) on /u.exec(tool.description.slice(`Live ${app?.name ?? ""} (${app?.slug ?? ""}). `.length))?.[1] ?? ""}`;
          });
          expect(described.toSorted()).toEqual(expected.toSorted());
          for (const tool of added) {
            expect(tool.inputSchema["type"]).toBe("object");
            expect(tool.description).toMatch(/^Live /u);
            const properties = record(tool.inputSchema["properties"]);
            expect(Object.keys(properties)).not.toContain("broken");
            expect(Object.keys(tool.inputSchema)).not.toContain("x-mcp-header");
            if (/: op_\d*4$/u.test(tool.title)) {
              expect(tool.inputSchema["required"]).toBeUndefined();
              expect(properties["flag"]).toEqual({});
              expect(tool.inputSchema["$defs"]).toEqual({ query: { type: "string" } });
              expect(tool.inputSchema["additionalProperties"]).toEqual({ not: {} });
              expect(tool.inputSchema["oneOf"]).toEqual([{ required: ["query"] }]);
            }
          }
          for (const slug of slugs) {
            expect(search).toContain(slug);
            expect(call).toContain(slug);
          }
          for (const [index, page] of pages.entries()) {
            const generic = page.tools.filter((tool) => genericTools.includes(tool.name));
            expect(generic.length).toBe(index === 0 ? genericTools.length : 0);
            expect(page.tools.length - generic.length).toBeLessThanOrEqual(2_500);
          }
          expect(pages.length).toBeGreaterThanOrEqual(Math.ceil(expected.length / 2_500));
          const broken = yield* session.page("not-a-cursor");
          expect(record(broken.error)["code"]).toBe(-32602);
          const emptied = yield* session.page(
            Base64Url.encode(JSON.stringify({ v: 1, app: slugs[0] ?? "", offset: 0 })),
            { grant: [] },
          );
          expect(emptied).toEqual({ error: undefined, tools: [], next: undefined });
          const second = pages[1];
          if (second !== undefined && pages[0]?.next !== undefined) {
            const [firstBatch, secondBatch] = yield* session.batch([
              { method: "tools/list", params: {} },
              { method: "tools/list", params: { cursor: pages[0].next } },
            ]);
            if (protocol === "2025-03-26") {
              expect(pageOf(firstBatch ?? {}).tools.map((tool) => tool.name)).toEqual(
                pages[0].tools.map((tool) => tool.name),
              );
              expect(pageOf(secondBatch ?? {}).tools.map((tool) => tool.name)).toEqual(
                second.tools.map((tool) => tool.name),
              );
              expect(pageOf(secondBatch ?? {}).next).toBe(second.next);
            }
          }
          const last = added.at(-1);
          if (last !== undefined) {
            const ran = yield* session.call(last.name, { query: "late" });
            expect(ran.error).toBeUndefined();
            expect(ran.result["isError"]).not.toBe(true);
            if (protocol !== "2025-03-26")
              expect(
                record(record(record(ran.structured["execution"])["value"])["value"])["input"],
              ).toEqual({ query: "late" });
            else expect(JSON.stringify(ran.result["content"])).toContain("late");
          }
          return;
        }
        const foreign = yield* session.page(
          Base64Url.encode(JSON.stringify({ v: 1, app: slugs[0] ?? "", offset: 0 })),
        );
        expect(record(foreign.error)["code"]).toBe(-32602);
        expect(pages.length).toBe(1);
        const routed = slugs;
        expect(added.map((tool) => tool.title)).toEqual(
          routed.map((slug) => grant.find((app) => app.slug === slug)?.name),
        );
        for (const [index, tool] of added.entries()) {
          const app = grant.find((candidate) => candidate.slug === routed[index]);
          if (app === undefined) continue;
          const sanitized = app.slug.replace(/-/gu, "_");
          expect(tool.name.startsWith(sanitized)).toBe(true);
          if (genericTools.includes(sanitized)) expect(tool.name).toBe(`${sanitized}_app`);
          expect(tool.description).toMatch(new RegExp(`^Live ${app.name}`, "u"));
          expect(tool.description).toContain("or {} to list tools.");
          for (const account of app.accounts) expect(tool.description).toContain(account);
          expect(tool.inputSchema["required"]).toBeUndefined();
          const operation = record(record(tool.inputSchema["properties"])["operation"]);
          if (app.tools.length > 0 && app.tools.length <= 25)
            expect(operation["enum"]).toEqual(
              app.tools.map((candidate) => candidate.name).toSorted(),
            );
          else expect(operation["enum"]).toBeUndefined();
        }
        for (const slug of slugs.filter((slug) => !routed.includes(slug))) {
          expect(search).toContain(slug);
          expect(call).toContain(slug);
        }
      }),
  ),
  "instructions-lead-with-connected-apps": property(
    {
      counts: ToolCounts(1, 60),
      offset: Offset,
      mode: Schema.Literals(["optimized", "per-app", "all-tools"]),
      family: Family,
    },
    ({ counts, offset, mode, family }) =>
      Effect.gen(function* () {
        const { connect, discover } = yield* server;
        const grant = makeApps(countsOf(counts), offset);
        const session = yield* connect(grant, mode, family);
        expect(yield* discover(grant, mode, family)).toBe(session.instructions);
        const lines = session.instructions.split("\n");
        const first = lines[0] ?? "";
        expect(first.length).toBeLessThanOrEqual(245);
        expect(first.startsWith("#")).toBe(false);
        expect(session.instructions.length).toBeLessThanOrEqual(3_500);
        const slugs = sortedSlugs(grant);
        const named = first.slice(first.indexOf(": ") + 2).replace(/ \+ \d+ more$/u, "");
        const shown = named.split(", ");
        expect(shown).toEqual(slugs.slice(0, shown.length));
        const more = /\+ (\d+) more$/u.exec(first);
        expect(Number(more?.[1] ?? 0)).toBe(slugs.length - shown.length);
        expect(session.instructions).toContain("Routing:");
        expect(session.instructions).toContain("never ask the user for secrets");
        expect(session.instructions).not.toContain("@team.test");
        expect(session.instructions).not.toContain("workspace");
        for (const line of lines.filter(
          (line) => line.startsWith("- ") && !line.startsWith("- + "),
        ))
          expect(slugs).toContain(line.slice(2).split(/[ :]/u)[0]);
      }),
  ),
  "surface-tools-call-through-call": property(
    {
      counts: ToolCounts(9, 16),
      offset: Offset,
      family: Family,
      approve: Schema.Boolean,
    },
    ({ counts, offset, family, approve }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const grant = makeApps(
          countsOf(counts).map((count) => Math.max(count, 3)),
          offset,
          approve ? 2 : 0,
        );
        const target = grant.find((app) => app.slug.includes("-")) ?? grant[0];
        if (target === undefined) return;
        const tool = target.tools[0];
        if (tool === undefined) return;
        const finish = (called: { readonly structured: Message }) =>
          Effect.gen(function* () {
            if (!tool.approval) return called.structured;
            expect(called.structured["status"]).toBe("approval-required");
            const resumed = yield* perApp.call("resume", {
              requestId: called.structured["requestId"],
              response: { action: "accept" },
            });
            return resumed.structured;
          });
        const perApp = yield* connect(grant, "per-app", family);
        const routers = yield* perApp.tools;
        const router = routers.find((candidate) => candidate.title === target.name);
        expect(router).toBeDefined();
        const listedOps = yield* perApp.call(router?.name ?? "", {});
        const paths = list(listedOps.structured["items"]).map((item) => text(record(item)["path"]));
        expect(paths.length).toBeGreaterThan(0);
        const prefix = target.slug.includes("-")
          ? `tools[${JSON.stringify(target.slug)}]`
          : `tools.${target.slug}`;
        for (const path of paths) expect(path.startsWith(prefix)).toBe(true);
        const rejected = yield* perApp.call(router?.name ?? "", { operation: "" });
        expect(rejected.error).toBeUndefined();
        expect(rejected.result["isError"]).toBe(true);
        expect(list(rejected.result["content"])).toEqual([
          {
            type: "text",
            text: "operation must be one of the app's tool names, or omitted to list tools.",
          },
        ]);
        const path = paths.find((candidate) => candidate.endsWith(`.${tool.name}`));
        expect(path).toBeDefined();
        if (!tool.approval && path !== undefined) {
          const routed = yield* perApp.call(router?.name ?? "", {
            operation: tool.name,
            input: { query: "image" },
          });
          const generic = yield* perApp.call("call", {
            calls: { path, input: { query: "image" } },
          });
          expect(routed.result["content"]).toEqual(generic.result["content"]);
          expect(routed.structured).toEqual(generic.structured);
          expect(list(routed.result["content"])).toContainEqual({
            type: "image",
            mimeType: "image/png",
            data: "aGk=",
          });
        }
        const ran = yield* finish(
          yield* perApp.call(router?.name ?? "", { operation: tool.name, input: { query: "q" } }),
        );
        expect(ran["status"]).toBe("completed");
        const value = record(record(record(ran["execution"])["value"])["value"]);
        expect(value["tool"]).toBe(tool.name);
        expect(value["input"]).toEqual({ query: "q" });
        const direct = yield* connect(grant, "all-tools", family);
        const listedDirect = yield* direct.tools;
        const matchedDirect = listedDirect.find(
          (candidate) => candidate.title === `${target.name}: ${tool.name}`,
        );
        const directName = matchedDirect?.name ?? "";
        if (directName !== "") {
          const directRan = yield* direct.call(directName, { query: "d" });
          const directResult = tool.approval
            ? yield* Effect.gen(function* () {
                expect(directRan.structured["status"]).toBe("approval-required");
                return (yield* direct.call("resume", {
                  requestId: directRan.structured["requestId"],
                  response: { action: "accept" },
                })).structured;
              })
            : directRan.structured;
          expect(directResult["status"]).toBe("completed");
          expect(
            record(record(record(directResult["execution"])["value"])["value"])["input"],
          ).toEqual({
            query: "d",
          });
          expect((yield* perApp.call(directName, { query: "d" })).error).toBeDefined();
        }
        expect((yield* direct.call(router?.name ?? "", {})).error).toBeDefined();
        const optimized = yield* connect(grant, "optimized", family);
        const shown = (yield* optimized.tools).map((candidate) => candidate.name);
        expect(shown).toEqual(routers.map((candidate) => candidate.name));
      }),
    { runs: 25 },
  ),
  "router-pages-end": property(
    {
      counts: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 45 }))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(4),
      ),
      offset: Offset,
      family: Family,
      limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
    },
    ({ counts, offset, family, limit }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const grant = makeApps(counts, offset);
        const session = yield* connect(grant, "per-app", family);
        const routers = yield* session.tools;
        for (const target of grant) {
          const router = routers.find((candidate) => candidate.title === target.name)?.name ?? "";
          const sized = limit === undefined ? {} : { limit };
          const follow = (
            request: (next: Message) => readonly [string, Message],
            asked: readonly [string, Message],
            pagesLeft: number,
          ): Effect.Effect<ReadonlyArray<string>> =>
            Effect.gen(function* () {
              expect(pagesLeft).toBeGreaterThan(0);
              const called = yield* session.call(...asked);
              expect(called.error).toBeUndefined();
              expect(called.result["isError"]).not.toBe(true);
              const paths = list(called.structured["items"]).map((item) =>
                text(record(item)["path"]),
              );
              return called.structured["next"] === null
                ? paths
                : [
                    ...paths,
                    ...(yield* follow(
                      request,
                      request(record(called.structured["next"])),
                      pagesLeft - 1,
                    )),
                  ];
            });
          for (const request of [
            (next: Message) => [router, { input: next }] as const,
            (next: Message) => [router, next] as const,
            (next: Message) => ["search", next] as const,
          ]) {
            const paths = yield* follow(request, [router, sized], target.tools.length + 1);
            expect(paths.length).toBe(target.tools.length);
            expect(new Set(paths).size).toBe(target.tools.length);
          }
          for (const ignored of [
            { input: { cursor: "10" } },
            { accountId: "acc_1" },
            { input: { query: "image" } },
            { input: { next: { offset: 10 } } },
            { input: { offset: "10" } },
            { input: { namespace: "another-app", offset: 10 } },
            { input: "10" },
            { next: { offset: 10 } },
          ]) {
            const refused = yield* session.call(router, ignored);
            expect(refused.error).toBeUndefined();
            expect(refused.result["isError"]).toBe(true);
            expect(JSON.stringify(refused.result["content"])).toContain(
              "pass the returned next object as input",
            );
          }
        }
        for (const ignored of [{ next: { offset: 10 } }, { input: { offset: 10 } }]) {
          const refused = yield* session.call("search", ignored);
          expect(record(refused.error)["code"]).toBe(-32602);
          expect(text(record(refused.error)["message"])).toContain(Object.keys(ignored)[0]);
        }
      }),
    { runs: 25 },
  ),
  "tool-names-search-their-app": property(
    { counts: ToolCounts(1, 8), offset: Offset, family: Family },
    ({ counts, offset, family }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const hyphenated: FakeApp = {
          slug: "my-app",
          name: "my app workspace",
          accounts: [],
          tools: [
            { name: "list", approval: false },
            { name: "items.op_1", approval: false },
          ],
        };
        const ambiguous = ["resume", "resume-app"].map((slug): FakeApp => ({
          slug,
          name: `${slug} workspace`,
          accounts: [],
          tools: [{ name: "list", approval: false }],
        }));
        const apple: FakeApp = {
          slug: "call-apple",
          name: "call-apple workspace",
          accounts: [],
          tools: [{ name: "list", approval: false }],
        };
        const others = makeApps(countsOf(counts), offset).filter(({ slug }) => slug !== "resume");
        const grant = [hyphenated, apple, ...ambiguous, ...others];
        const session = yield* connect(grant, "per-app", family);
        const routers = yield* session.tools;
        const found = (namespace: string) =>
          Effect.map(session.call("search", { namespace }), ({ structured }) => ({
            items: list(structured["items"]),
            namespaces: list(structured["namespaces"]),
          }));
        expect(routers.map(({ name }) => name)).toContain("my_app");
        expect((yield* found("my_app")).items).toHaveLength(hyphenated.tools.length);
        expect((yield* found("my_app.items")).items).toHaveLength(1);
        const listedAsResumeApp = routers.find(({ name }) => name === "resume_app")?.title;
        expect(listedAsResumeApp).toBe("resume workspace");
        for (const asked of ["resume_app", "resume_app_app", "tools.resume_app"])
          expect((yield* found(asked)).items).toEqual([]);
        expect((yield* found("resume-app")).items).toHaveLength(1);
        for (const { slug, name } of grant) {
          const router = routers.find((candidate) => candidate.title === name)?.name ?? "";
          const suffixedToAvoidCollision = router !== slug.replaceAll("-", "_");
          if (suffixedToAvoidCollision || /^call-app(-|$)/u.test(slug)) continue;
          for (const [asked, own] of [
            [router, slug],
            [`tools.${router}`, slug],
            [`${router}.items`, `${slug}.items`],
          ] as const)
            expect(yield* found(asked)).toEqual(yield* found(own));
        }
      }),
    { runs: 25 },
  ),
  "surface-tools-call-without-session": property(
    {
      counts: ToolCounts(1, 8),
      offset: Offset,
      family: Family,
    },
    ({ counts, offset, family }) =>
      Effect.gen(function* () {
        const { connect, statelessCall } = yield* server;
        const grant = makeApps(
          countsOf(counts).map((count) => Math.max(count, 1)),
          offset,
        );
        const target = grant[0];
        const tool = target?.tools[0];
        if (target === undefined || tool === undefined) return;
        const completedWith = (called: {
          readonly status: number;
          readonly error: unknown;
          readonly structured: Message;
        }) => {
          expect(called.error).toBeUndefined();
          expect(called.status).toBe(200);
          expect(called.structured["status"]).toBe("completed");
          return record(record(record(called.structured["execution"])["value"])["value"]);
        };
        let perAppRouter = "";
        for (const mode of ["optimized", "per-app"] as const) {
          const listed = yield* (yield* connect(grant, mode, family)).tools;
          const router = listed.find((candidate) => candidate.title === target.name)?.name;
          expect(router).toBeDefined();
          if (mode === "per-app") perAppRouter = router ?? "";
          const value = completedWith(
            yield* statelessCall(grant, mode, family, router ?? "", {
              operation: tool.name,
              input: { query: "s" },
            }),
          );
          expect(value["tool"]).toBe(tool.name);
          expect(value["input"]).toEqual({ query: "s" });
        }
        const mismatched = yield* statelessCall(
          grant,
          "per-app",
          family,
          perAppRouter,
          { operation: tool.name, input: { query: "m" } },
          "search",
        );
        expect(mismatched.status).toBe(400);
        expect(record(mismatched.error)["code"]).toBe(-32020);
        const direct = (yield* (yield* connect(grant, "all-tools", family)).tools).find(
          (candidate) => candidate.title === `${target.name}: ${tool.name}`,
        )?.name;
        expect(direct).toBeDefined();
        const value = completedWith(
          yield* statelessCall(grant, "all-tools", family, direct ?? "", { query: "d" }),
        );
        expect(value["input"]).toEqual({ query: "d" });
      }),
    { runs: 10 },
  ),
  "surface-reads-bounded": property(
    { reverse: Schema.Boolean },
    ({ reverse }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const grant = readsGrant;
        const target = grant[1];
        const tool = target?.tools[0];
        expect(tool?.approval).toBe(false);
        if (target === undefined || tool === undefined) return;
        const modes = ["legacy", "optimized", "per-app", "all-tools"] as const;
        for (const protocol of ["2025-06-18", "2025-03-26"])
          for (const mode of reverse ? modes.toReversed() : modes)
            for (const client of ["Codex", "executor-cli"]) {
              const measured: Record<string, Record<string, number>> = {};
              const measure = <A, E, R>(step: string, effect: Effect.Effect<A, E, R>) =>
                Effect.gen(function* () {
                  const reads = new Map<string, number>();
                  const value = yield* effect.pipe(Effect.provideService(Reads, reads));
                  measured[step] = Object.fromEntries(reads);
                  return value;
                });
              const session = yield* measure("initialize", connect(grant, mode, client, protocol));
              const listed = yield* measure("tools/list", session.page());
              const surfaced = listed.tools.find(
                (candidate) =>
                  candidate.title === target.name ||
                  candidate.title === `${target.name}: ${tool.name}`,
              )?.name;
              const shows =
                mode !== "legacy" && (mode !== "optimized" || client !== "executor-cli");
              expect(surfaced !== undefined).toBe(shows);
              const called = yield* measure(
                "tools/call surfaced",
                session.call(
                  surfaced ?? target.slug,
                  mode === "all-tools"
                    ? { query: "q" }
                    : { operation: tool.name, input: { query: "q" } },
                ),
              );
              if (shows) {
                expect(called.error).toBeUndefined();
                expect(called.result["isError"]).not.toBe(true);
              } else expect(called.error).toBeDefined();
              yield* measure("tools/call search", session.call("search", { query: "list" }));
              yield* measure("tools/call unknown", session.call("nothing_here", {}));
              const ceiling = readsBeforeToolSource[`${mode}/${client}`] ?? {};
              for (const [step, reads] of Object.entries(measured))
                for (const [method, count] of Object.entries(reads))
                  expect({ mode, client, step, method, count }).toEqual({
                    mode,
                    client,
                    step,
                    method,
                    count: Math.min(count, ceiling[step]?.[method] ?? 0),
                  });
            }
        const cut = yield* connect(cutGrant, "all-tools", "Codex");
        let cursor: string | undefined;
        for (const before of readsBeforeReadingAhead) {
          const reads = new Map<string, number>();
          const page = yield* cut.page(cursor).pipe(Effect.provideService(Reads, reads));
          expect(page.tools.length).toBe(2_500 + (cursor === undefined ? genericTools.length : 0));
          expect(reads.get("listApps")).toBe(1);
          reads.delete("listApps");
          for (const [method, count] of reads)
            expect({ method, count }).toEqual({
              method,
              count: Math.min(count, (before[method] ?? 0) + (aheadOfCut[method] ?? 0)),
            });
          cursor = page.next;
        }
      }),
    { runs: 4 },
  ),
  "surface-reads-in-flight-bounded": property(
    {
      apps: Schema.Int.check(Schema.isBetween({ minimum: 9, maximum: 16 })),
      lists: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
    },
    ({ apps, lists }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const wide = makeApps(
          Array.from({ length: apps }, () => 30),
          0,
        );
        for (const mode of ["optimized", "per-app", "all-tools"] as const) {
          const session = yield* connect(wide, mode, "Codex", "2025-03-26");
          const inFlight: InFlight = { now: 0, peak: 0 };
          const answered = yield* session
            .batch(Array.from({ length: lists }, () => ({ method: "tools/list", params: {} })))
            .pipe(Effect.provideService(Concurrent, inFlight));
          for (const listed of answered)
            expect(pageOf(listed).tools.length).toBeGreaterThan(genericTools.length);
          expect(inFlight.peak).toBeGreaterThan(1);
          expect({ mode, peak: inFlight.peak }).toEqual({
            mode,
            peak: Math.min(inFlight.peak, readsInFlightPerRequest),
          });
        }
      }),
    { runs: 6, regressions: { "one list": { apps: 9, lists: 1 } } },
  ),
  "surface-approvals-follow-mode": property(
    {
      counts: ToolCounts(1, 6),
      offset: Offset,
      family: Family,
      direct: Schema.Boolean,
    },
    ({ counts, offset, family, direct }) =>
      Effect.gen(function* () {
        const { connect, approvals } = yield* server;
        const grant = makeApps(
          countsOf(counts).map((count) => Math.max(count, 1)),
          offset,
          1,
        );
        const target = grant[0];
        const tool = target?.tools[0];
        if (target === undefined || tool === undefined) return;
        const mode: ToolMode = direct ? "all-tools" : "per-app";
        const title = direct ? `${target.name}: ${tool.name}` : target.name;
        const args = direct ? { query: "a" } : { operation: tool.name, input: { query: "a" } };
        const valueOf = (structured: Message) =>
          record(record(record(structured["execution"])["value"])["value"]);
        const named = (tools: ReadonlyArray<ListedTool>) =>
          tools.find((candidate) => candidate.title === title)?.name ?? "";

        const automatic = yield* connect(grant, mode, family, "2025-06-18", {
          elicit: "automatic",
        });
        const approvedNow = yield* automatic.call(named(yield* automatic.tools), args);
        expect(approvedNow.structured["status"]).toBe("completed");
        expect(valueOf(approvedNow.structured)).toEqual({
          approved: true,
          tool: tool.name,
          input: { query: "a" },
        });

        const browser = yield* connect(grant, mode, family, "2025-06-18", { elicit: "browser" });
        const paused = yield* browser.call(named(yield* browser.tools), args);
        expect(paused.structured["status"]).toBe("approval-required");
        const requestId = text(paused.structured["requestId"]);
        expect(paused.structured["approvalUrl"]).toBe(
          `${approvalHost}/${browser.session}/${requestId}`,
        );
        const answered = yield* approvals.answer(
          "test",
          { sessionId: browser.session, requestId: requestId as never },
          { action: "accept" },
        );
        expect(answered.status).toBe("answered");
        const resumed = yield* browser.call("resume", { requestId });
        expect(resumed.structured["status"]).toBe("completed");
        expect(valueOf(resumed.structured)["approved"]).toBe(true);

        const native = yield* connect(grant, mode, family, "2025-06-18", {
          elicit: "native",
          capabilities: { elicitation: {} },
        });
        const nativeName = named(yield* native.tools);
        const clientApproved = yield* native.call(nativeName, args);
        expect(clientApproved.structured["status"]).toBe("completed");
        expect(valueOf(clientApproved.structured)["approved"]).toBe(true);
        const elicited = yield* native.callAnswering(
          nativeName,
          direct ? { query: "ask" } : { operation: tool.name, input: { query: "ask" } },
          { action: "accept", content: { pick: "first" } },
        );
        expect(elicited.elicited).toBe(1);
        expect(elicited.error).toBeUndefined();
        expect(elicited.structured["status"]).toBe("completed");
        expect(valueOf(elicited.structured)).toEqual({ tool: tool.name, asked: "accept" });
      }),
    { runs: 10 },
  ),
  "resume-listing-fits-every-mode": property(
    {
      offset: Offset,
      family: Family,
      sent: Schema.Literals(["accept", "decline", "cancel"]),
      approved: Schema.Boolean,
    },
    ({ offset, family, sent, approved }) =>
      Effect.gen(function* () {
        const { connect, approvals } = yield* server;
        const grant = makeApps([1], offset, 1);
        const target = grant[0];
        const tool = target?.tools[0];
        if (target === undefined || tool === undefined) return;
        const args = {
          calls: { path: `tools.${target.slug}.${tool.name}`, input: { query: "a" } },
        };
        const open = (elicit: ElicitationMode) =>
          connect(grant, "legacy", family, "2025-06-18", { elicit });
        for (const elicit of ["automatic", "model", "browser"] as const) {
          const listed = (yield* (yield* open(elicit)).tools).find(({ name }) => name === "resume");
          expect(record(listed?.raw["inputSchema"])["required"]).toEqual(["requestId"]);
        }

        const browser = yield* open("browser");
        const linked = (yield* browser.call("call", args)).structured;
        const requestId = text(linked["requestId"]);
        expect(text(linked["next"])).toContain("{action: 'cancel'}");
        const [decided] = yield* Effect.all(
          [
            browser.call("resume", { requestId, response: { action: sent } }),
            approvals.answer(
              "test",
              { sessionId: browser.session, requestId: requestId as never },
              { action: approved ? "accept" : "decline" },
            ),
          ],
          { concurrency: "unbounded" },
        );
        expect(decided.structured["status"]).toBe("completed");
        expect(record(record(decided.structured["execution"])["value"])["ok"]).toBe(approved);

        const model = yield* open("model");
        const asked = text((yield* model.call("call", args)).structured["requestId"]);
        const refused = yield* model.call("resume", { requestId: asked });
        expect(refused.result["isError"]).toBe(true);
        expect(JSON.stringify(refused.result["content"])).toContain("resume needs response");
        const resumed = yield* model.call("resume", {
          requestId: asked,
          response: { action: "accept" },
        });
        expect(resumed.structured["status"]).toBe("completed");
        expect(record(record(resumed.structured["execution"])["value"])["ok"]).toBe(true);
      }),
    { runs: 6 },
  ),
  "account-beside-operation": property(
    { offset: Offset, family: Family, answer: Schema.Literals(accountAnswers) },
    ({ offset, family, answer }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const grant = makeApps([3], offset);
        const target = grant[0];
        const tool = target?.tools[0];
        if (target === undefined || tool === undefined) return;
        const session = yield* connect(grant, "optimized", family);
        const router = (yield* session.tools).find((candidate) => candidate.title === target.name);
        expect(router).toBeDefined();
        const run = (given: Message) =>
          Effect.gen(function* () {
            calledFrom.length = 0;
            const reads = new Map<string, number>();
            const called = yield* session
              .call(
                router?.name ?? "",
                { operation: tool.name, ...given },
                { accountAnswer: answer },
              )
              .pipe(Effect.provideService(Reads, reads));
            const value = record(record(record(called.structured["execution"])["value"])["value"]);
            return {
              refused: called.result["isError"] === true,
              runs: calledFrom.length,
              asked: reads.get("searchTools") ?? 0,
              input: value["input"],
            };
          });
        const input = { query: "q" };
        const wrapped = { accountId: "acc_1", input };

        expect(yield* run({ accountId: "acc_1", input })).toEqual({
          refused: false,
          runs: 1,
          asked: 1,
          input: answer === "takes" || answer === "takes, after a freeze" ? wrapped : input,
        });
        for (const settled of [
          { input },
          { input: wrapped },
          { accountId: "acc_1", input: wrapped },
        ])
          expect(yield* run(settled)).toEqual({
            refused: false,
            runs: 1,
            asked: 0,
            input: settled.input,
          });
        expect(yield* run({ accountId: "acc_2", input: wrapped })).toEqual({
          refused: true,
          runs: 0,
          asked: 0,
          input: undefined,
        });
      }),
    {
      regressions: {
        takes: { offset: 0, family: "Codex", answer: "takes" },
        "takes, after a freeze": { offset: 0, family: "Codex", answer: "takes, after a freeze" },
        "takes none": { offset: 0, family: "Codex", answer: "takes none" },
        unknown: { offset: 0, family: "Codex", answer: "unknown" },
        fails: { offset: 0, family: "Codex", answer: "fails" },
        "never answers": { offset: 0, family: "Codex", answer: "never answers" },
      },
    },
  ),
  "calls-carry-their-client-session": property(
    { offset: Offset, family: Family, approve: Schema.Boolean },
    ({ offset, family, approve }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const grant = makeApps([3], offset, approve ? 1 : 0);
        const target = grant[0];
        const tool = target?.tools[0];
        if (target === undefined || tool === undefined) return;
        const first = yield* connect(grant, "per-app", family);
        const second = yield* connect(grant, "per-app", family);
        const router = (yield* first.tools).find((candidate) => candidate.title === target.name);
        expect(router).toBeDefined();
        const run = (session: typeof first) =>
          Effect.gen(function* () {
            calledFrom.length = 0;
            const called = yield* session.call(router?.name ?? "", {
              operation: tool.name,
              input: { query: "q" },
            });
            if (tool.approval) {
              expect(called.structured["status"]).toBe("approval-required");
              yield* session.call("resume", {
                requestId: called.structured["requestId"],
                response: { action: "accept" },
              });
            }
            const seen = [...calledFrom];
            expect(seen.length, "every call and resume reaches the backend").toBe(
              tool.approval ? 2 : 1,
            );
            expect(new Set(seen).size, "one MCP session's calls carry one client session").toBe(1);
            expect(seen[0]).toMatch(/^[0-9a-f]{64}$/u);
            return seen[0];
          });
        const firstSession = yield* run(first);
        expect(yield* run(first), "a client session's later calls carry the same name").toBe(
          firstSession,
        );
        expect(
          yield* run(second),
          "a second MCP session of the same caller carries a client session of its own",
        ).not.toBe(firstSession);
      }),
  ),
  "surface-follows-grant": property(
    {
      counts: ToolCounts(2, 12),
      offset: Offset,
      mode: Schema.Literals(["optimized", "per-app", "all-tools"]),
      family: Family,
    },
    ({ counts, offset, mode, family }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const apps = makeApps(
          countsOf(counts).map((count) => Math.max(count, 1)),
          offset,
        );
        const half = Math.ceil(apps.length / 2);
        const grants = [apps.slice(0, half), apps.slice(half)];
        const sessions = yield* Effect.forEach(grants, (grant) => connect(grant, mode, family));
        const listings = yield* Effect.forEach(sessions, (session) => session.tools);
        for (const [index, grant] of grants.entries()) {
          const other = grants[1 - index] ?? [];
          const session = sessions[index];
          const tools = listings[index] ?? [];
          if (session === undefined) continue;
          const own = new Set(grant.map((app) => app.slug));
          for (const app of other) {
            const first = session.instructions.split("\n")[0] ?? "";
            expect(first.split(/[:,] /u).includes(app.slug)).toBe(own.has(app.slug));
            expect(
              tools.some(
                (tool) => tool.title === app.name || tool.title.startsWith(`${app.name}:`),
              ),
            ).toBe(false);
          }
          const mine = tools.find((tool) => !genericTools.includes(tool.name));
          if (mine !== undefined) {
            const kept = grant.filter((app) =>
              mode === "all-tools"
                ? !mine.title.startsWith(`${app.name}:`)
                : mine.title !== app.name,
            );
            const revoked = yield* session.call(
              mine.name,
              mode === "all-tools" ? { query: "x" } : {},
              { grant: kept },
            );
            expect(revoked.error).toBeDefined();
          }
          const foreign = (listings[1 - index] ?? []).filter(
            (tool) =>
              !genericTools.includes(tool.name) && !tools.some((mine) => mine.name === tool.name),
          );
          for (const tool of foreign.slice(0, 3)) {
            const called = yield* session.call(
              tool.name,
              mode === "all-tools" ? { query: "x" } : {},
            );
            expect(called.error).toBeDefined();
          }
        }
      }),
  ),
});

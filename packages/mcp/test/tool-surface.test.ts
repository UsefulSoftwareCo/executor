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
import { Context, Effect, Option, Predicate, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  CallTool,
  defaultMcpLimits,
  makeMcp,
  SearchTool,
  type McpBackend,
  type ToolMode,
} from "../src/index.ts";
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

const appId = (slug: string) => `app_${slug}` as AppId;
const versionId = (slug: string) => `dpl_${slug}` as VersionId;
const slugOf = (app: string) => app.slice("app_".length);

const sdkTool = (app: FakeApp, tool: FakeTool): AppTool => ({
  app: appId(app.slug),
  version: versionId(app.slug),
  name: tool.name as ToolName,
  description: `${tool.name} on ${app.name}.\nMore detail.`,
  inputSchema: {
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

const fakeBackend = (): McpBackend<Error> => {
  let approvals = 0;
  const find = (app: string) =>
    Effect.map(Grant, (apps) => apps.find((candidate) => candidate.slug === slugOf(app)));
  const unused = Effect.die("not used by these tests");
  return {
    listSkills: () => unused,
    bundleSkills: () => unused,
    readSkill: () => unused,
    authorizeElicitation: () => Effect.void,
    listApps: () => Effect.map(Grant, (apps) => [builtin, ...apps.map(listed)]),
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
    searchTools: ({ targets, query, offset, limit }) =>
      Effect.map(Grant, (apps) => {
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
    callTool: ({ app, tool, input }) =>
      Effect.flatMap(find(app), (found): Effect.Effect<ToolCallResult, Error> => {
        const named = found?.tools.find((candidate) => candidate.name === tool);
        if (found === undefined || named === undefined)
          return Effect.fail(new Error(`No tool ${tool} in ${app}`));
        if (!named.approval)
          return Effect.succeed({
            status: "completed",
            value: { app: found.slug, tool, input: input ?? null },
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
    resumeInvocation: (request, response) =>
      Effect.succeed(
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
    findEventSubscription: () => Effect.succeed(null),
    subscribeEvent: () => unused,
    unsubscribeEvent: () => unused,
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
const statelessProtocol = "2026-07-28";

const server = Effect.gen(function* () {
  const host = yield* makeMcp({
    backend: fakeBackend(),
    caller: Effect.succeed("test"),
    mode: Effect.succeed("model"),
    toolMode: Effect.map(Mode, (mode) => mode),
    instructions: legacyInstructions,
    limits: defaultMcpLimits,
    annotateSkillRead: () => Effect.void,
  });
  let ids = 0;
  const post = (
    grant: ReadonlyArray<FakeApp>,
    mode: ToolMode,
    body: Message | ReadonlyArray<Message>,
    session: string | undefined,
    protocol: string,
    headers: Readonly<Record<string, string>> = {},
  ) =>
    Effect.gen(function* () {
      const request = HttpServerRequest.fromWeb(
        new Request("http://mcp.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(session === undefined
              ? {}
              : { "mcp-session-id": session, "mcp-protocol-version": protocol }),
            ...headers,
          },
          body: JSON.stringify(body),
        }),
      );
      const answered = { session, text: "" };
      yield* HttpEffect.toHandled(
        host.http.pipe(Effect.provideService(Grant, grant), Effect.provideService(Mode, mode)),
        (_request, response) =>
          Effect.gen(function* () {
            const web = HttpServerResponse.toWeb(response, {
              context: yield* Effect.context<never>(),
            });
            answered.text = yield* Effect.promise(() => web.text());
            answered.session = web.headers.get("mcp-session-id") ?? session;
          }),
      ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
      return { session: answered.session, messages: messagesOf(answered.text) };
    });
  const connect = (
    grant: ReadonlyArray<FakeApp>,
    mode: ToolMode,
    client: string,
    protocol = "2025-06-18",
  ) =>
    Effect.gen(function* () {
      const opened = yield* post(
        grant,
        mode,
        {
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: protocol,
            capabilities: {},
            clientInfo: { name: client, version: "1" },
          },
        },
        undefined,
        protocol,
      );
      const session = opened.session;
      yield* post(
        grant,
        mode,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        session,
        protocol,
      );
      const instructions = text(
        record(opened.messages.find((m) => m["id"] === 0)?.["result"])["instructions"],
      );
      const request = (method: string, params: Message) =>
        Effect.gen(function* () {
          ids += 1;
          const id = ids;
          const answered = yield* post(
            grant,
            mode,
            { jsonrpc: "2.0", id, method, params },
            session,
            protocol,
          );
          return answered.messages.find((message) => message["id"] === id) ?? {};
        });
      const batch = (calls: ReadonlyArray<{ readonly method: string; readonly params: Message }>) =>
        Effect.gen(function* () {
          const sent = calls.map((call) => {
            ids += 1;
            return { jsonrpc: "2.0", id: ids, method: call.method, params: call.params };
          });
          const answered = yield* post(grant, mode, sent, session, protocol);
          return sent.map(
            (entry) => answered.messages.find((message) => message["id"] === entry.id) ?? {},
          );
        });
      const page = (cursor?: string) =>
        Effect.map(request("tools/list", cursor === undefined ? {} : { cursor }), pageOf);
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
      const call = (name: string, args: Message) =>
        Effect.map(request("tools/call", { name, arguments: args }), (message) => ({
          error: message["error"],
          result: record(message["result"]),
          structured: record(record(message["result"])["structuredContent"]),
        }));
      const stateless = (name: string, args: Message) =>
        Effect.gen(function* () {
          ids += 1;
          const id = ids;
          const answered = yield* post(
            grant,
            mode,
            {
              jsonrpc: "2.0",
              id,
              method: "tools/call",
              params: {
                name,
                arguments: args,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": statelessProtocol,
                  "io.modelcontextprotocol/clientInfo": { name: client, version: "1" },
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
            },
            undefined,
            statelessProtocol,
            {
              "mcp-protocol-version": statelessProtocol,
              "mcp-method": "tools/call",
              "mcp-name": name,
            },
          );
          const message = answered.messages.find((entry) => entry["id"] === id) ?? {};
          return {
            error: message["error"],
            result: record(message["result"]),
            structured: record(record(message["result"])["structuredContent"]),
          };
        });
      return { instructions, tools, pages, page, batch, call, stateless };
    });
  return { connect };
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

tests(declarations, {
  "legacy-surface-unchanged": property(
    {
      scenario: Schema.Literals(["legacy-mode", "cli-optimized", "no-apps"]),
      counts: ToolCounts(1, 16),
      offset: Offset,
      mode: Schema.Literals(["optimized", "per-app", "all-tools", "legacy"]),
      family: Family,
      cliName: Schema.Boolean,
    },
    ({ scenario, counts, offset, mode, family, cliName }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const grant = scenario === "no-apps" ? [] : makeApps(countsOf(counts), offset);
        const chosen: ToolMode =
          scenario === "legacy-mode" ? "legacy" : scenario === "cli-optimized" ? "optimized" : mode;
        const client =
          scenario === "cli-optimized" ? (cliName ? "executor-cli" : "Executor CLI") : family;
        const session = yield* connect(grant, chosen, client);
        expect(session.instructions).toBe(legacyInstructions);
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
    },
    ({ counts, offset, mode, family, scale, protocol }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const sized = countsOf(counts).map((count) => count * scale);
        const grant = makeApps(scale === 1 ? sized : sized.slice(0, 6), offset);
        const session = yield* connect(grant, mode, family, protocol);
        const pages = yield* session.pages;
        const tools = pages.flatMap((page) => page.tools);
        const names = tools.map((tool) => tool.name);
        expect(new Set(names).size).toBe(names.length);
        for (const name of names) expect(name).toMatch(toolName);
        expect(names.filter((name) => genericTools.includes(name))).toEqual(genericTools);
        const added = tools.filter((tool) => !genericTools.includes(tool.name));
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
        const { connect } = yield* server;
        const grant = makeApps(countsOf(counts), offset);
        const session = yield* connect(grant, mode, family);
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
  "stateless-calls-keep-mcp-name": property(
    {
      counts: ToolCounts(1, 8),
      offset: Offset,
      mode: Schema.Literals(["optimized", "per-app", "all-tools"]),
      family: Family,
    },
    ({ counts, offset, mode, family }) =>
      Effect.gen(function* () {
        const { connect } = yield* server;
        const grant = makeApps(
          countsOf(counts).map((count) => Math.max(count, 1)),
          offset,
        );
        const session = yield* connect(grant, mode, family);
        const listed = (yield* session.tools).filter((tool) => !genericTools.includes(tool.name));
        expect(listed.length).toBeGreaterThan(0);
        for (const tool of listed.slice(0, 3)) {
          const args = mode === "all-tools" ? { query: "s" } : {};
          const inSession = yield* session.call(tool.name, args);
          const stateless = yield* session.stateless(tool.name, args);
          expect(stateless.error).toBeUndefined();
          expect(stateless.structured["status"]).toBe(inSession.structured["status"]);
        }
      }),
  ),
});

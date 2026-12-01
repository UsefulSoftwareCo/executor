import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Option, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { memberMcpUpstream } from "../support/member-mcp-upstream.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const Described = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const Stored = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Tuple([
      Schema.Literal("A member's tool list was stored"),
      Schema.Struct({
        app: Schema.String,
        digest: Schema.String,
        newContents: Schema.Boolean,
      }),
    ]),
  }),
);

const StoredTools = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Tuple([
      Schema.Literal("A member's tool list was stored"),
      Schema.Struct({ app: Schema.String, tools: Schema.Number, newContents: Schema.Boolean }),
    ]),
  }),
);
const Evicted = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Tuple([
      Schema.Literal("Member tool lists were evicted"),
      Schema.Struct({ app: Schema.String, members: Schema.Number, lists: Schema.Number }),
    ]),
  }),
);

const evictedApart = (expected: { readonly members: number; readonly lists: number }) =>
  Effect.gen(function* () {
    const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
    const evidence = yield* Evidence,
      target = yield* Target,
      fs = yield* FileSystem.FileSystem;
    const upstream = yield* memberMcpUpstream({ manyTools: 30 });
    const app = yield* deploy(actors.owner, `Members evicted ${randomUUID().slice(0, 8)}`, [
      memberToolsManifest,
      memberToolsApp(upstream.url),
    ]);
    yield* setAudience(app.id, { kind: "everyone" });
    yield* linkKey(actors.owner, app.id, "work", upstream.many.token);
    yield* linkKey(actors.member, app.id, "work", upstream.few.token);
    const owner = yield* agent(actors.owner, "owner");
    const member = yield* agent(actors.member, "member");
    const many = yield* upstream.toolNames(upstream.many);
    const few = yield* upstream.toolNames(upstream.few);
    const expectedPaths = (names: ReadonlyArray<string>) =>
      ["ping", ...names.map((name) => `work.${name}`)]
        .map((name) => `tools[${JSON.stringify(app.slug)}].${name}`)
        .toSorted();
    const searched = (who: typeof owner, step: string) =>
      Effect.map(
        who.tool(step, "search", { namespace: app.slug, query: "", limit: 500 }, Searched),
        (found) => found.items.map((item) => item.path).toSorted(),
      );
    const logged = Effect.map(fs.readFileString(`${target.directory}/server.log`), (log) => {
      const lines = log.split("\n");
      return {
        stored: lines.flatMap((line) => {
          const decoded = Schema.decodeUnknownOption(StoredTools)(line);
          return decoded._tag === "Some" && decoded.value.message[1].app === app.id
            ? [decoded.value.message[1]]
            : [];
        }),
        evicted: lines.flatMap((line) => {
          const decoded = Schema.decodeUnknownOption(Evicted)(line);
          return decoded._tag === "Some" && decoded.value.message[1].app === app.id
            ? [decoded.value.message[1]]
            : [];
        }),
      };
    });
    expect(yield* searched(owner, "The owner searches")).toEqual(expectedPaths(many));
    expect(yield* searched(member, "The member searches")).toEqual(expectedPaths(few));
    const afterMember = yield* logged;
    expect(afterMember.evicted, "the member's list evicted the owner's").toEqual([
      { app: app.id, ...expected },
    ]);
    expect(yield* searched(owner, "The owner searches again")).toEqual(expectedPaths(many));
    const afterOwner = yield* logged;
    yield* evidence.json("evicted.json", { afterMember, afterOwner });
    expect(
      afterOwner.stored.filter((row) => row.newContents).map((row) => row.tools),
      "the owner's evicted list was written again, as the owner's",
    ).toEqual([many.length + 1, few.length + 1, many.length + 1]);
  }).pipe(Effect.provide(McpClient.layer));

const writtenWhileEvicting = Effect.gen(function* () {
  const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
  const evidence = yield* Evidence,
    target = yield* Target,
    fs = yield* FileSystem.FileSystem;
  const upstream = yield* memberMcpUpstream({ manyTools: 30 });
  const app = yield* deploy(actors.owner, `Members storing ${randomUUID().slice(0, 8)}`, [
    memberToolsManifest,
    memberToolsApp(upstream.url),
  ]);
  yield* setAudience(app.id, { kind: "everyone" });
  yield* linkKey(actors.owner, app.id, "work", upstream.many.token);
  yield* linkKey(actors.member, app.id, "work", upstream.few.token);
  const owner = yield* agent(actors.owner, "owner");
  const member = yield* agent(actors.member, "member");
  const many = yield* upstream.toolNames(upstream.many);
  const few = yield* upstream.toolNames(upstream.few);
  const expectedPaths = (names: ReadonlyArray<string>) =>
    ["ping", ...names.map((name) => `work.${name}`)]
      .map((name) => `tools[${JSON.stringify(app.slug)}].${name}`)
      .toSorted();
  const searched = (who: typeof owner, step: string) =>
    Effect.map(
      who.tool(step, "search", { namespace: app.slug, query: "", limit: 500 }, Searched),
      (found) => found.items.map((item) => item.path).toSorted(),
    );
  const stored = Effect.map(fs.readFileString(`${target.directory}/server.log`), (log) =>
    log.split("\n").flatMap((line) => {
      const decoded = Schema.decodeUnknownOption(StoredTools)(line);
      return decoded._tag === "Some" && decoded.value.message[1].app === app.id
        ? [decoded.value.message[1]]
        : [];
    }),
  );
  const first = yield* Effect.forkChild(
    searched(owner, "The owner searches, and their list is held between its two writes"),
  );
  yield* Effect.sleep("2 seconds");
  expect(yield* searched(member, "The member searches while the owner's list is held")).toEqual(
    expectedPaths(few),
  );
  expect(yield* Fiber.join(first)).toEqual(expectedPaths(many));
  expect(yield* searched(owner, "The owner searches again")).toEqual(expectedPaths(many));
  const rows = yield* stored;
  yield* evidence.json("written-while-evicting.json", { rows });
  expect(
    rows.map((row) => row.tools),
    "each member's list was stored once, the member's after the owner's held list had been written whole",
  ).toEqual([many.length + 1, few.length + 1]);
}).pipe(Effect.provide(McpClient.layer));

const indexedAfterEviction = Effect.gen(function* () {
  const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
  const evidence = yield* Evidence;
  const upstream = yield* memberMcpUpstream({ manyTools: 30 });
  const app = yield* deploy(actors.owner, `Members indexed ${randomUUID().slice(0, 8)}`, [
    memberToolsManifest,
    memberToolsApp(upstream.url),
  ]);
  yield* setAudience(app.id, { kind: "everyone" });
  yield* linkKey(actors.owner, app.id, "work", upstream.many.token);
  yield* linkKey(actors.member, app.id, "work", upstream.few.token);
  const owner = yield* agent(actors.owner, "owner");
  const member = yield* agent(actors.member, "member");
  const many = yield* upstream.toolNames(upstream.many);
  const few = yield* upstream.toolNames(upstream.few);
  const expectedPaths = (names: ReadonlyArray<string>) =>
    ["ping", ...names.map((name) => `work.${name}`)]
      .map((name) => `tools[${JSON.stringify(app.slug)}].${name}`)
      .toSorted();
  const searched = (who: typeof owner, step: string) =>
    Effect.map(
      who.tool(step, "search", { namespace: app.slug, query: "", limit: 500 }, Searched),
      (found) => found.items.map((item) => item.path).toSorted(),
    );
  expect(yield* searched(owner, "The owner's list is stored")).toEqual(expectedPaths(many));
  yield* Effect.sleep("1500 millis");
  expect(
    yield* searched(owner, "The owner searches again, which starts a refresh that is held"),
  ).toEqual(expectedPaths(many));
  yield* Effect.sleep("1 second");
  expect(
    yield* searched(member, "The member's list evicts the owner's while the refresh is held"),
  ).toEqual(expectedPaths(few));
  yield* Effect.sleep("9 seconds");
  const after = yield* searched(owner, "The owner searches after the held refresh wrote");
  yield* evidence.json("indexed-after-eviction.json", { after });
  expect(after, "the owner's list is searchable after it was written again").toEqual(
    expectedPaths(many),
  );
}).pipe(Effect.provide(McpClient.layer));

layer(HostedLive, { excludeTestServices: true })("Self-host member tool lists", (it) => {
  it.effect(
    scenarios.selfHostAppsMemberRowsEvicted.title,
    (context) => withHostedCase(context, evictedApart({ members: 1, lists: 1 })),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsMemberListsEvicted.title,
    (context) => withHostedCase(context, evictedApart({ members: 1, lists: 1 })),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsMemberListWrittenWhileEvicting.title,
    (context) => withHostedCase(context, writtenWhileEvicting),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsMemberListIndexedAfterEviction.title,
    (context) => withHostedCase(context, indexedAfterEviction),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsMemberListShowsWhatFits.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const upstream = yield* memberMcpUpstream({ manyTools: 10_000 });
          const app = yield* deploy(actors.owner, `Member fits ${randomUUID().slice(0, 8)}`, [
            memberToolsManifest,
            memberToolsApp(upstream.url),
          ]);
          yield* linkKey(actors.owner, app.id, "work", upstream.many.token);
          const owner = yield* agent(actors.owner, "owner");
          const many = yield* upstream.toolNames(upstream.many);
          expect(many.length + 1, "the app lists 10,001 tools with its own ping").toBe(10_001);
          const last = many[many.length - 1] ?? "";
          const path = `tools[${JSON.stringify(app.slug)}].work.${last}`;
          const Page = Schema.Struct({
            items: Schema.Array(Schema.Struct({ path: Schema.String })),
            remaining: Schema.Number,
            unavailableApps: Schema.Array(
              Schema.Struct({ app: Schema.String, reason: Schema.String }),
            ),
          });
          const page = yield* owner.tool(
            "Search a list over the tool cap",
            "search",
            { namespace: app.slug, query: "", limit: 100 },
            Page,
          );
          expect(page.items.length + page.remaining, "search holds the first 10,000").toBe(10_000);
          const reasons = page.unavailableApps
            .filter((entry) => entry.app === app.id)
            .map((entry) => entry.reason);
          expect(reasons.length).toBe(1);
          expect(reasons[0]).toContain(
            "has 10,001 tools; search holds the first 10,000, so 1 is not shown. They can still be called by name.",
          );
          const named = yield* owner.tool(
            "Search for the tool not held",
            "search",
            { namespace: app.slug, query: last, limit: 5 },
            Page,
          );
          expect(
            named.items.map((item) => item.path),
            "the 10,001st tool is not in search",
          ).not.toContain(path);
          yield* upstream.forget;
          const called = yield* owner.raw("Call the tool not held by name", "call", {
            calls: { path, input: {} },
          });
          const received = yield* upstream.received;
          yield* evidence.json("what-fits.json", { called: called.structuredContent, received });
          expect(
            received.some(
              (row) =>
                row.member === upstream.many.label &&
                row.method === "tools/call" &&
                row.tool === last,
            ),
            "the call by name reached the upstream",
          ).toBe(true);
          const answered = Schema.decodeUnknownSync(
            Schema.Struct({
              execution: Schema.Struct({ value: Schema.Struct({ ok: Schema.Literal(true) }) }),
            }),
          )(called.structuredContent);
          expect(answered.execution.value.ok).toBe(true);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
  it.effect(
    scenarios.selfHostAppsPerCallApprovalEvicted.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, organization, deploy, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence,
            target = yield* Target,
            fs = yield* FileSystem.FileSystem,
            mcp = yield* McpClient;
          const upstream = yield* memberMcpUpstream({ manyTools: 30 });
          const base = memberToolsApp(upstream.url);
          const app = yield* deploy(actors.owner, `Asked evicted ${randomUUID().slice(0, 8)}`, [
            memberToolsManifest,
            {
              ...base,
              content: base.content.replace(
                `    url: ${JSON.stringify(upstream.url)},`,
                `    url: ${JSON.stringify(upstream.url)},
    approval: ({ tool }) => (tool === "list_events" || tool === "get_event" ? "ask" : undefined),`,
              ),
            },
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "work", upstream.few.token);
          yield* linkKey(actors.member, app.id, "work", upstream.many.token);
          const owner = yield* agent(actors.owner, "owner");
          const member = yield* agent(actors.member, "member");
          const automatic = yield* mcp.connect(owner.key.key, "self-host-asked-evicted", {
            organization,
            mode: "automatic",
          });
          const path = (tool: string) => `tools[${JSON.stringify(app.slug)}].work.${tool}`;
          const statusOf = (structured: unknown) =>
            Option.getOrUndefined(
              Option.map(
                Schema.decodeUnknownOption(Schema.Struct({ status: Schema.String }))(structured),
                (decoded) => decoded.status,
              ),
            );
          const byName = (when: string) =>
            Effect.gen(function* () {
              yield* upstream.holdLists(true);
              const called = yield* automatic.use(`Call by name ${when}`, (client, signal) =>
                client.callTool(
                  { name: "call", arguments: { calls: { path: path("list_events"), input: {} } } },
                  undefined,
                  { signal },
                ),
              );
              const executed = yield* automatic.use(`Execute by name ${when}`, (client, signal) =>
                client.callTool(
                  {
                    name: "execute",
                    arguments: { code: `return await ${path("get_event")}({});` },
                  },
                  undefined,
                  { signal },
                ),
              );
              yield* upstream.holdLists(false);
              return {
                called: statusOf(called.structuredContent),
                executed: statusOf(executed.structuredContent),
              };
            });
          const evictions = Effect.map(fs.readFileString(`${target.directory}/server.log`), (log) =>
            log.split("\n").flatMap((line) => {
              const decoded = Schema.decodeUnknownOption(Evicted)(line);
              return decoded._tag === "Some" && decoded.value.message[1].app === app.id
                ? [decoded.value.message[1]]
                : [];
            }),
          );
          const cold = yield* byName("before any listing");
          yield* owner.raw("The owner searches", "search", {
            namespace: app.slug,
            query: "",
            limit: 500,
          });
          yield* member.raw("The member searches, evicting the owner's row", "search", {
            namespace: app.slug,
            query: "",
            limit: 500,
          });
          const evicted = yield* evictions;
          const afterEviction = yield* byName("after the owner's list was evicted");
          const calls = (yield* upstream.received).filter((row) => row.method === "tools/call");
          yield* evidence.json("asked-evicted.json", { cold, evicted, afterEviction, calls });
          expect(evicted.length, "the member's list evicted the owner's row").toBeGreaterThan(0);
          expect(cold, "asked before any listing").toEqual({
            called: "approval-required",
            executed: "approval-required",
          });
          expect(afterEviction, "asked after the owner's list was evicted").toEqual({
            called: "approval-required",
            executed: "approval-required",
          });
          expect(calls, "nothing reached the remote before it was approved").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsPerCallApprovalLate.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, organization, deploy, agent, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence,
            mcp = yield* McpClient;
          const upstream = yield* memberMcpUpstream({ manyTools: 30 });
          const base = memberToolsApp(upstream.url);
          const app = yield* deploy(actors.owner, `Approval late ${randomUUID().slice(0, 8)}`, [
            memberToolsManifest,
            {
              ...base,
              content: base.content.replace(
                `    url: ${JSON.stringify(upstream.url)},`,
                `    url: ${JSON.stringify(upstream.url)},
    approval: ({ tool }) => {
      if (tool !== "list_events") return undefined;
      const until = Date.now() + 6500;
      while (Date.now() < until) {}
      return "allow";
    },`,
              ),
            },
          ]);
          yield* linkKey(actors.owner, app.id, "work", upstream.few.token);
          const owner = yield* agent(actors.owner, "owner");
          yield* owner.raw("List the member's tools", "search", {
            namespace: app.slug,
            query: "",
            limit: 100,
          });
          yield* upstream.forget;
          const automatic = yield* mcp.connect(owner.key.key, "self-host-approval-late", {
            organization,
            mode: "automatic",
          });
          const called = yield* automatic.use(
            "Call a listed read whose approval function answers late",
            (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: {
                      path: `tools[${JSON.stringify(app.slug)}].work.list_events`,
                      input: {},
                    },
                  },
                },
                undefined,
                { signal },
              ),
          );
          const received = (yield* upstream.received).filter((row) => row.method === "tools/call");
          yield* evidence.json("approval-late.json", {
            called: called.structuredContent,
            received,
          });
          expect(
            Option.getOrUndefined(
              Option.map(
                Schema.decodeUnknownOption(Schema.Struct({ status: Schema.String }))(
                  called.structuredContent,
                ),
                (decoded) => decoded.status,
              ),
            ),
            "an allow that comes after Executor stopped waiting counts as ask",
          ).toBe("approval-required");
          expect(received, "nothing reached the remote before it was approved").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsPerCallAllowCapped.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, organization, deploy, agent, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence,
            mcp = yield* McpClient;
          const upstream = yield* memberMcpUpstream({ manyTools: 40 });
          const base = memberToolsApp(upstream.url);
          const app = yield* deploy(actors.owner, `Allow capped ${randomUUID().slice(0, 8)}`, [
            memberToolsManifest,
            {
              ...base,
              content: base.content.replace(
                `    url: ${JSON.stringify(upstream.url)},`,
                `    url: ${JSON.stringify(upstream.url)},
    approval: ({ tool }) => (tool === "create_event" ? "allow" : undefined),`,
              ),
            },
          ]);
          yield* linkKey(actors.owner, app.id, "work", upstream.few.token);
          const owner = yield* agent(actors.owner, "owner");
          yield* owner.raw("List the member's tools", "search", {
            namespace: app.slug,
            query: "",
            limit: 100,
          });
          const path = `tools[${JSON.stringify(app.slug)}].work.create_event`;
          const byModel = yield* mcp.connect(owner.key.key, "self-host-per-call-by-model", {
            organization,
            mode: "model",
          });
          const modelAnswer = yield* byModel.use(
            "Call the allowed write where the model answers approvals",
            (client, signal) =>
              client.callTool(
                { name: "call", arguments: { calls: { path, input: {} } } },
                undefined,
                {
                  signal,
                },
              ),
          );
          const inExecutor = yield* mcp.connect(owner.key.key, "self-host-per-call-in-executor", {
            organization,
            mode: "browser",
          });
          const executorAnswer = yield* inExecutor.use(
            "Call the allowed write where approvals are answered in Executor",
            (client, signal) =>
              client.callTool(
                { name: "call", arguments: { calls: { path, input: {} } } },
                undefined,
                {
                  signal,
                },
              ),
          );
          const statusOf = (structured: unknown) =>
            Option.getOrUndefined(
              Option.map(
                Schema.decodeUnknownOption(Schema.Struct({ status: Schema.String }))(structured),
                (decoded) => decoded.status,
              ),
            );
          const calls = (yield* upstream.received)
            .filter((row) => row.method === "tools/call")
            .map((row) => row.tool);
          yield* evidence.json("allow-capped.json", {
            model: modelAnswer.structuredContent,
            executor: executorAnswer.structuredContent,
            calls,
          });
          expect(
            statusOf(modelAnswer.structuredContent),
            "a write the app allows runs unasked where the model answers approvals",
          ).toBe("completed");
          expect(
            statusOf(executorAnswer.structuredContent),
            "the same write is still asked where approvals must be answered in Executor",
          ).toBe("approval-required");
          expect(calls, "only the unasked call reached the remote").toEqual(["create_event"]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsMemberListsEvictedByBytes.title,
    (context) => withHostedCase(context, evictedApart({ members: 1, lists: 1 })),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsMemberListsApart.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence,
            target = yield* Target,
            fs = yield* FileSystem.FileSystem;
          const upstream = yield* memberMcpUpstream({ manyTools: 60 });
          const files = [memberToolsManifest, memberToolsApp(upstream.url)];
          const apart = yield* deploy(
            actors.owner,
            `Members apart ${randomUUID().slice(0, 8)}`,
            files,
          );
          yield* setAudience(apart.id, { kind: "everyone" });
          yield* linkKey(actors.owner, apart.id, "work", upstream.many.token);
          yield* linkKey(actors.member, apart.id, "work", upstream.few.token);
          const owner = yield* agent(actors.owner, "owner");
          const member = yield* agent(actors.member, "member");
          const many = yield* upstream.toolNames(upstream.many);
          const few = yield* upstream.toolNames(upstream.few);
          const pathIn = (slug: string, name: string) => `tools[${JSON.stringify(slug)}].${name}`;
          const searched = (who: typeof owner, step: string, slug: string) =>
            Effect.map(
              who.tool(step, "search", { namespace: slug, query: "", limit: 500 }, Searched),
              (found) => found.items.map((item) => item.path).toSorted(),
            );
          const ownerFound = yield* searched(owner, "The owner searches", apart.slug);
          const memberFound = yield* searched(member, "The member searches", apart.slug);
          expect(ownerFound).toEqual(
            ["ping", ...many.map((name) => `work.${name}`)]
              .map((name) => pathIn(apart.slug, name))
              .toSorted(),
          );
          expect(memberFound).toEqual(
            ["ping", ...few.map((name) => `work.${name}`)]
              .map((name) => pathIn(apart.slug, name))
              .toSorted(),
          );
          const ownersOnly = many.find((name) => !few.includes(name)) ?? "";
          const described = yield* member.tool(
            "The member describes one of the owner's tools",
            "describe",
            { paths: [pathIn(apart.slug, `work.${ownersOnly}`)] },
            Described,
          );
          expect(described.items, "the member cannot see the owner's tool").toEqual([]);
          yield* upstream.forget;
          const called = yield* member.raw("The member calls one of the owner's tools", "call", {
            calls: { path: pathIn(apart.slug, `work.${ownersOnly}`), input: {} },
          });
          const received = yield* upstream.received;
          yield* evidence.json("apart.json", {
            many: many.length,
            few,
            called: called.structuredContent,
            received,
          });
          expect(
            received.filter((row) => row.method === "tools/call").map((row) => row.member),
            "the member's call went upstream as the member, never as the owner",
          ).toEqual(
            received.filter((row) => row.method === "tools/call").map(() => upstream.few.label),
          );
          const answered = Schema.decodeUnknownSync(
            Schema.Struct({
              execution: Schema.Struct({ value: Schema.Struct({ ok: Schema.Boolean }) }),
            }),
          )(called.structuredContent);
          expect(answered.execution.value.ok, "the owner's tool is not the member's to call").toBe(
            false,
          );

          const same = yield* deploy(
            actors.owner,
            `Members alike ${randomUUID().slice(0, 8)}`,
            files,
          );
          yield* setAudience(same.id, { kind: "everyone" });
          yield* linkKey(actors.owner, same.id, "work", upstream.few.token);
          yield* linkKey(actors.member, same.id, "work", upstream.few.token);
          const ownerAlike = yield* searched(owner, "The owner searches the second app", same.slug);
          const memberAlike = yield* searched(
            member,
            "The member searches the second app",
            same.slug,
          );
          expect(memberAlike).toEqual(ownerAlike);
          const stored = (yield* fs.readFileString(`${target.directory}/server.log`))
            .split("\n")
            .flatMap((line) => {
              const decoded = Schema.decodeUnknownOption(Stored)(line);
              return decoded._tag === "Some" && decoded.value.message[1].app === same.id
                ? [decoded.value.message[1]]
                : [];
            });
          yield* evidence.json("alike.json", { stored });
          expect(stored.length, "each member's list was stored").toBeGreaterThanOrEqual(2);
          expect(new Set(stored.map((row) => row.digest)).size, "one list, one digest").toBe(1);
          expect(
            stored.filter((row) => row.newContents).length,
            "the list's contents were written once",
          ).toBe(1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});

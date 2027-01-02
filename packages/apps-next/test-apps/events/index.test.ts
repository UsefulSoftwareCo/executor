import { expect, it } from "@effect/vitest";
import { Accounts, McpServer, Provider } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";
import { app, IssueOpened } from "./index.ts";

const setUp = Testing.make(app, { migrations: new URL("./migrations", import.meta.url) });

it.effect(
  "an event emitted in a committed transaction names no member when the emit names none, whoever called",
  () =>
    Effect.gen(function* () {
      const test = yield* setUp;
      yield* test.callTool(
        "open_issue",
        { repo: "acme/api", number: 1, title: "Broken", fail: false },
        { as: "u1" },
      );
      expect(
        (yield* test.events).map(({ name, id, data, member }) => ({ name, id, data, member })),
      ).toEqual([
        {
          name: "issue.opened",
          id: "acme/api#1",
          data: { repo: "acme/api", number: 1, title: "Broken" },
          member: null,
        },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("an event emitted in a transaction that rolls back is not emitted", () =>
  Effect.gen(function* () {
    const test = yield* setUp;
    const call = yield* test.callTool(
      "open_issue",
      { repo: "acme/api", number: 2, title: "Undone", fail: true },
      { as: "u1" },
    );
    expect(call.isError).toBe(true);
    expect(yield* test.events).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("an event emitted outside a transaction is kept when the handler fails afterwards", () =>
  Effect.gen(function* () {
    const test = yield* setUp;
    const call = yield* test.callTool(
      "announce",
      { repo: "acme/web", number: 3, title: "Kept", fail: true, id: "kept", member: "u2" },
      { as: "u1" },
    );
    expect(call.isError).toBe(true);
    expect(
      (yield* test.events).map((event) => [event.id, event.member]),
      "the member the emit names, not the caller",
    ).toEqual([["kept", "u2"]]);
  }).pipe(Effect.scoped),
);

it.effect("two emits with one id are one event", () =>
  Effect.gen(function* () {
    const test = yield* setUp;
    const issue = { repo: "acme/web", number: 4, title: "Twice", fail: false, id: "same" };
    yield* test.callTool("announce", issue, { as: "u1" });
    yield* test.callTool("announce", issue, { as: "u1" });
    expect((yield* test.events).map((event) => event.id)).toEqual(["same"]);
  }).pipe(Effect.scoped),
);

it.effect(
  "two different events with one id are two events: an event is identified by name and id",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(twoNamesApp);
      yield* test.callTool("both", {}, { as: "u1" });
      expect((yield* test.events).map((event) => [event.name, event.id])).toEqual([
        ["issue.opened", "delivery-1"],
        ["issue.updated", "delivery-1"],
      ]);
    }).pipe(Effect.scoped),
);

const Opened = McpServer.event("issue.opened", {
  description: "An issue was opened.",
  payload: Schema.Struct({ repo: Schema.String }),
});
const Updated = McpServer.event("issue.updated", {
  description: "An issue was updated.",
  payload: Schema.Struct({ repo: Schema.String }),
});
const Both = Tool.make("both", { success: Schema.String });
const BothTools = Toolkit.make(Both);
const twoNamesApp = Layer.mergeAll(
  McpServer.toolkit(BothTools),
  McpServer.events(Opened, Updated),
).pipe(
  Layer.provide(
    BothTools.toLayer({
      both: () =>
        Effect.gen(function* () {
          yield* Opened.emit({ repo: "acme/api" }, { id: "delivery-1" });
          yield* Updated.emit({ repo: "acme/api" }, { id: "delivery-1" });
          return "both";
        }).pipe(Effect.orDie),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "two-names",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const Unlisted = McpServer.event("issue.unlisted", {
  description: "An event no server registers.",
  payload: Schema.Struct({ repo: Schema.String }),
});
const Shout = Tool.make("shout", { success: Schema.String, failure: McpServer.EventNotRegistered });
const ShoutTools = Toolkit.make(Shout);
const unregisteredApp = McpServer.toolkit(ShoutTools).pipe(
  Layer.provide(
    ShoutTools.toLayer({
      shout: () =>
        Unlisted.emit({ repo: "acme/api" }).pipe(
          Effect.as("shouted"),
          Effect.catchTag("EventRefused", Effect.die),
        ),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "unregistered",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect("emitting an event no server registers fails with EventNotRegistered", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(unregisteredApp);
    const call = yield* test.callTool("shout", {}, { as: "u1" });
    expect(call.isError).toBe(true);
    expect(call.text).toContain(
      `"issue.unlisted" is not among the events the app's MCP server registers`,
    );
    expect(yield* test.events).toEqual([]);
  }).pipe(Effect.scoped),
);

it("an emit's member is a user id: anything but a string is a type error", () => {
  const emitWithNumber = () =>
    // @ts-expect-error member is the user id string an account or session gives
    IssueOpened.emit({ repo: "acme/api", number: 1, title: "Typed" }, { member: 7 });
  expect(typeof emitWithNumber).toBe("function");
});

it.effect("an emit whose member is empty or only spaces is refused, naming the event", () =>
  Effect.gen(function* () {
    const test = yield* setUp;
    for (const member of ["", "   "]) {
      const call = yield* test.callTool(
        "announce",
        {
          repo: "acme/api",
          number: 4,
          title: "Nobody",
          fail: false,
          id: `blank-${member.length}`,
          member,
        },
        { as: "u1" },
      );
      expect(call.isError).toBe(true);
    }
    expect(yield* test.events).toEqual([]);
  }).pipe(Effect.scoped),
);

const Desk = Provider.apiKey({ name: "Desk", label: "Key", hosts: ["desk.example"] });
const accounts = Accounts.declare({ user: { desk: Desk }, app: { board: Desk } });
const Noted = McpServer.event("note.added", {
  description: "A note was added.",
  payload: Schema.Struct({ text: Schema.String }),
});
const Note = Tool.make("note", {
  parameters: Schema.Struct({
    from: Schema.Literals(["desk", "board"]),
    member: Schema.optionalKey(Schema.String),
    accountId: Schema.optionalKey(Schema.String),
    readFirst: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.String,
  dependencies: [HttpClient.HttpClient],
});
const NoteTools = Toolkit.make(Note);
let betweenReadAndEmit: Effect.Effect<void> = Effect.void;
const accountsApp = Layer.mergeAll(McpServer.toolkit(NoteTools), McpServer.events(Noted)).pipe(
  Layer.provide(
    NoteTools.toLayer({
      note: ({ from, member, accountId, readFirst }) =>
        Effect.gen(function* () {
          const linked = yield* from === "desk" ? accounts.user.desk.mine : accounts.app.board;
          if (readFirst === true) yield* linked.credential;
          yield* betweenReadAndEmit;
          const account = accountId === undefined ? linked : { id: accountId, userId: "u1" };
          yield* Noted.emit({ text: from }, { account, member });
          return "noted";
        }).pipe(
          Effect.catchTag("EventRefused", ({ message }) => Effect.succeed(message)),
          Effect.orDie,
        ),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "accounts",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
const linked = { tokens: { "desk:u1#acc_work": "key-work", board: "key-board" } };

it.effect("an event from a member's account is that member's and names the account", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(accountsApp, linked);
    yield* test.callTool("note", { from: "desk" }, { as: "u1" });
    yield* test.callTool("note", { from: "board" }, { as: "u1" });
    yield* test.callTool("note", { from: "board", member: "u2" }, { as: "u1" });
    expect(
      (yield* test.events).map(({ data, member, account }) => ({ data, member, account })),
    ).toEqual([
      { data: { text: "desk" }, member: "u1", account: "acc_work" },
      { data: { text: "board" }, member: null, account: null },
      { data: { text: "board" }, member: "u2", account: null },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("an event names the account its data was read with, also once that link has ended", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(accountsApp, linked);
    betweenReadAndEmit = test.endLink("desk:u1#acc_work");
    yield* Effect.addFinalizer(() => Effect.sync(() => void (betweenReadAndEmit = Effect.void)));
    yield* test.callTool("note", { from: "desk", readFirst: true }, { as: "u1" });
    yield* test.callTool("note", { from: "desk", accountId: "acc_earlier" }, { as: "u1" });
    expect((yield* test.events).map(({ member, account }) => ({ member, account }))).toEqual([
      { member: "u1", account: "acc_work" },
      { member: "u1", account: "acc_earlier" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("an emit that names an account it cannot name for that member is refused", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(accountsApp, linked);
    const other = yield* test.callTool("note", { from: "desk", member: "u2" }, { as: "u1" });
    expect(JSON.stringify(other)).toContain("another member's account");
    const unlinked = yield* test.callTool("note", { from: "desk" }, { as: "u3" });
    expect(JSON.stringify(unlinked)).toContain("could not identify");
    const foreign = yield* test.callTool(
      "note",
      { from: "desk", accountId: "12345" },
      { as: "u1" },
    );
    expect(JSON.stringify(foreign)).toContain("not Executor's");
    expect(yield* test.events).toEqual([]);
  }).pipe(Effect.scoped),
);

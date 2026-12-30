import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { app, ownTools, trackerTools } from "./index.ts";

const named = (tools: ReadonlyArray<{ readonly name: string }>) =>
  tools.map((tool) => tool.name).toSorted();

it.effect(
  "a member with two accounts unlinked is listed one connect tool naming both, beside the tools that need none",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, { print: "none" });
      const tools = yield* test.listTools({ as: "ada" });
      expect(named(tools)).toEqual(["connect", "ping"]);
      const connect = tools.find((tool) => tool.name === "connect");
      expect(connect?.description).toBe(
        "Connect one of your own accounts to work-tools: tracker, calendar. Until you do, work-tools's tools that act as you through it are not listed. Work tools for the team. Calling this with the account's name returns a secure link where you connect it yourself; no credential passes through this call.",
      );
      expect(connect?.inputSchema).toEqual({
        type: "object",
        properties: { account: { type: "string", enum: ["tracker", "calendar"] } },
        required: ["account"],
      });
      const linked = yield* test.callTool("connect", { account: "calendar" }, { as: "ada" });
      expect(linked.structured).toEqual({
        account: "calendar",
        url: "https://executor.test/accounts/calendar",
      });
      expect(linked.text).toBe(
        "Open this link to connect your calendar account to work-tools: https://executor.test/accounts/calendar. Once it is connected, this app's tools that act as you are listed.",
      );
      const other = yield* test.callTool("connect", { account: "mail" }, { as: "ada" });
      expect(other.isError).toBe(true);
      expect(other.text).toBe("mail is not an account work-tools still needs connected");
    }),
);

it.effect(
  "once one account is linked its tools are listed and connect names only the other, with no argument; once both are, connect is gone",
  () =>
    Effect.gen(function* () {
      const one = yield* Testing.make(app, { tokens: { "tracker:ada": "t-ada" }, print: "none" });
      const tools = yield* one.listTools({ as: "ada" });
      expect(named(tools)).toEqual(["connect", "ping", "tracker_issues"]);
      const connect = tools.find((tool) => tool.name === "connect");
      expect(connect?.description).toBe(
        "Connect your own calendar account to work-tools. Until you do, work-tools's tools that act as you are not listed. Work tools for the team. Calling this returns a secure link where you connect the account yourself; no credential passes through this call.",
      );
      expect(connect?.inputSchema).toEqual({ type: "object", properties: {} });
      expect((yield* one.callTool("connect", {}, { as: "ada" })).structured).toEqual({
        account: "calendar",
        url: "https://executor.test/accounts/calendar",
      });
      const both = yield* Testing.make(app, {
        tokens: { "tracker:ada": "t-ada", "calendar:ada": "c-ada" },
        print: "none",
      });
      expect(named(yield* both.listTools({ as: "ada" }))).toEqual(["ping", "tracker_issues"]);
      const gone = yield* Effect.exit(both.callTool("connect", {}, { as: "ada" }));
      expect(String(gone), "a member with everything linked has no connect tool").toContain(
        "Tool 'connect' not found",
      );
    }),
);

it.effect(
  "each member sees their own state: one who linked is listed the tools, one who did not is listed connect",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        tokens: { "tracker:ada": "t-ada", "calendar:ada": "c-ada" },
        print: "none",
      });
      expect(named(yield* test.listTools({ as: "ada" }))).toEqual(["ping", "tracker_issues"]);
      expect(named(yield* test.listTools({ as: "bea" }))).toEqual(["connect", "ping"]);
    }),
);

const Own = Tool.make("connect", {
  description: "The app's own connect",
  success: Schema.String,
}).annotate(Tool.Readonly, true);
const OwnTools = Toolkit.make(Own);
const withOwnConnect = Layer.mergeAll(
  trackerTools,
  ownTools,
  McpServer.toolkit(OwnTools).pipe(
    Layer.provide(OwnTools.toLayer({ connect: () => Effect.succeed("the app's own") })),
  ),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "work-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect(
  "an app's own tool named connect is held back while an account is unlinked, and comes back once all are linked",
  () =>
    Effect.gen(function* () {
      const unlinked = yield* Testing.make(withOwnConnect, { print: "none" });
      const listed = yield* unlinked.listTools({ as: "ada" });
      expect(listed.filter((tool) => tool.name === "connect")).toHaveLength(1);
      expect(listed.find((tool) => tool.name === "connect")?.description).not.toBe(
        "The app's own connect",
      );
      expect(
        (yield* unlinked.callTool("connect", { account: "tracker" }, { as: "ada" })).structured,
      ).toEqual({ account: "tracker", url: "https://executor.test/accounts/tracker" });
      const linked = yield* Testing.make(withOwnConnect, {
        tokens: { "tracker:ada": "t-ada", "calendar:ada": "c-ada" },
        print: "none",
      });
      expect(
        (yield* linked.listTools({ as: "ada" })).find((tool) => tool.name === "connect")
          ?.description,
      ).toBe("The app's own connect");
      expect((yield* linked.callTool("connect", {}, { as: "ada" })).text).toContain(
        "the app's own",
      );
    }),
);

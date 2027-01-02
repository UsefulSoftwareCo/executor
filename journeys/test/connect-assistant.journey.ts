import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { copySetup, steps } from "../src/journeys/connect-assistant.ts";
import { copied } from "./support/clipboard.ts";

journey(steps, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Connections", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: "Connections" })
        .click(),
    );
    yield* web.act("open Connect", (page) => page.getByRole("button", { name: "Connect" }).click());
    yield* web.act("see Claude's steps", (page) =>
      page.getByRole("heading", { level: 3, name: "Add Executor to Claude" }).waitFor(),
    );
    yield* web.checkpoint("connector");
    const shown = yield* web.read("read the MCP URL shown", (page) =>
      page.getByRole("article", { name: "Claude setup" }).getByRole("code").textContent(),
    );
    expect(shown).toBe(`${local.origin}/mcp`);
    yield* web.act("choose Claude Code", (page) =>
      page.getByRole("button", { name: "Claude Code", exact: true }).click(),
    );
    yield* web.act("see Claude Code's command", (page) =>
      page.getByRole("article", { name: "Claude Code setup" }).waitFor(),
    );
    const command = yield* web.checkpoint("command");
    expect(command).toContain("claude mcp add");
    yield* web.act("choose Other", (page) => page.getByRole("button", { name: "Other" }).click());
    yield* web.act("see the custom client steps", (page) =>
      page.getByRole("article", { name: /Other|custom/i }).waitFor(),
    );
    yield* web.checkpoint("other");
    yield* web.act("choose Muse", (page) => page.getByRole("button", { name: "Muse" }).click());
    yield* web.act("see Muse's steps", (page) =>
      page.getByRole("article", { name: "Muse setup" }).waitFor(),
    );
    const muse = yield* web.checkpoint("muse");
    expect(muse).toContain(
      "Create a Custom Connector named Executor for this remote MCP server: http://<loopback>/mcp.",
    );
    expect(muse).toContain("Click Connect in Muse and sign in to Executor, then approve.");
    expect(muse).not.toContain("Choose your team");
    expect(muse).not.toContain("Under Access");
  }),
);

journey(copySetup, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Connections", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: "Connections" })
        .click(),
    );
    yield* web.act("open Connect", (page) => page.getByRole("button", { name: "Connect" }).click());
    yield* web.act("see Claude's steps", (page) =>
      page.getByRole("heading", { level: 3, name: "Add Executor to Claude" }).waitFor(),
    );
    yield* web.checkpoint("copy-buttons");
    expect(yield* web.read(...copied("Copy MCP URL"))).toBe(`${local.origin}/mcp`);
    yield* web.act("choose Claude Code", (page) =>
      page.getByRole("button", { name: "Claude Code", exact: true }).click(),
    );
    yield* web.act("see Claude Code's command", (page) =>
      page.getByRole("article", { name: "Claude Code setup" }).waitFor(),
    );
    yield* web.checkpoint("command");
    expect(yield* web.read(...copied("Copy assistant setup"))).toBe(
      `claude mcp add --transport http executor '${local.origin}/mcp'`,
    );
    yield* web.act("choose Muse", (page) => page.getByRole("button", { name: "Muse" }).click());
    yield* web.act("see Muse's steps", (page) =>
      page.getByRole("article", { name: "Muse setup" }).waitFor(),
    );
    yield* web.act("copy Muse's message", (page) =>
      page
        .getByRole("article", { name: "Muse setup" })
        .getByRole("button", { name: "Copy assistant setup" })
        .click(),
    );
    expect(yield* web.read(...copied("Copy assistant setup"))).toBe(
      `Create a Custom Connector named Executor for this remote MCP server: ${local.origin}/mcp. Use Streamable HTTP and OAuth, and register the app automatically. If your connect page says "Missing required parameters", create it again without the resource field. Show me the Connect button. After I approve, list Executor's tools to confirm the connection.`,
    );
  }),
);

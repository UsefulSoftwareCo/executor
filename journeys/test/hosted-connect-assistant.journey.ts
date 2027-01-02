import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { copy, steps } from "../src/journeys/hosted-connect-assistant.ts";
import { copied } from "./support/clipboard.ts";
import { openSignedIn } from "./support/hosted.ts";

for (const declaration of [steps.selfHost, steps.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/connect`);
      yield* web.act("open Connect", (page) =>
        page.getByRole("button", { name: "Connect" }).first().click(),
      );
      yield* web.act("see Claude's steps", (page) =>
        page.getByRole("heading", { level: 3, name: "Add Executor to Claude" }).waitFor(),
      );
      yield* web.checkpoint("connector");
      const shown = yield* web.read("read the MCP URL shown", (page) =>
        page.getByRole("article", { name: "Claude setup" }).getByRole("code").first().textContent(),
      );
      expect(shown?.startsWith(`${hosted.url}/`)).toBe(true);
      yield* web.act("choose Claude Code", async (page) => {
        await page.getByRole("button", { name: "Claude Code", exact: true }).click();
        await page.getByRole("article", { name: "Claude Code setup" }).waitFor();
      });
      const command = yield* web.checkpoint("command");
      expect(command).toContain("claude mcp add");
      yield* web.act("choose Other", async (page) => {
        await page.getByRole("button", { name: "Other" }).click();
        await page.getByRole("article", { name: /Other|custom/iu }).waitFor();
      });
      yield* web.checkpoint("other");
      yield* web.act("choose Muse", async (page) => {
        await page.getByRole("button", { name: "Muse" }).click();
        await page.getByRole("article", { name: "Muse setup" }).waitFor();
      });
      const muse = yield* web.checkpoint("muse");
      expect(muse).toContain(
        "Create a Custom Connector named Executor for this remote MCP server:",
      );
      expect(muse).toContain(
        "Click Connect in Muse and sign in to Executor. Choose your team, then approve.",
      );
      expect(muse).not.toContain("Under Access");
    }),
  );

for (const declaration of [copy.selfHost, copy.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/connect`);
      yield* web.act("open Connect", (page) =>
        page.getByRole("button", { name: "Connect" }).first().click(),
      );
      yield* web.act("see Claude's steps", (page) =>
        page.getByRole("heading", { level: 3, name: "Add Executor to Claude" }).waitFor(),
      );
      yield* web.checkpoint("copy-buttons");
      const shown = yield* web.read("read the MCP URL shown", (page) =>
        page.getByRole("article", { name: "Claude setup" }).getByRole("code").first().textContent(),
      );
      const url = yield* web.read(...copied("Copy MCP URL"));
      expect(url).toBe(shown);
      expect(url.startsWith(`${hosted.url}/`)).toBe(true);
      yield* web.act("choose Claude Code", async (page) => {
        await page.getByRole("button", { name: "Claude Code", exact: true }).click();
        await page.getByRole("article", { name: "Claude Code setup" }).waitFor();
      });
      yield* web.checkpoint("command");
      expect(yield* web.read(...copied("Copy assistant setup"))).toBe(
        `claude mcp add --transport http executor '${url}'`,
      );
    }),
  );

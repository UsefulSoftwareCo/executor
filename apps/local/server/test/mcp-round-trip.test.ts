import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./mcp-round-trip.verifies.ts";

tests(declarations, {
  "lists-tools-then-skills": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const mcp = yield* host.mcp;
      const tools = yield* mcp.listTools;
      expect(tools.map((tool) => tool.name)).toMatchInlineSnapshot(`
        [
          "skills",
          "search",
          "describe",
          "call",
          "execute",
          "resume",
        ]
      `);
      const result = yield* mcp.callTool("skills", {});
      expect(host.normaliser.value(result)).toMatchObject({ isError: false });
      expect(host.normaliser.value(result)).toHaveProperty("structuredContent");
      const { structuredContent } = result as { readonly structuredContent: unknown };
      expect(host.normaliser.value(structuredContent)).toMatchInlineSnapshot(`
        {
          "skills": [
            {
              "app": {
                "id": "<id:1>",
                "name": "Executor",
                "slug": "executor",
              },
              "description": "Build and deploy Executor apps with tools, storage, UI, accounts and background work. Read before creating or changing an app.",
              "name": "app-authoring",
              "revision": "<id:3>",
              "version": "<id:2>",
            },
            {
              "app": {
                "id": "<id:1>",
                "name": "Executor",
                "slug": "executor",
              },
              "description": "Get an app ready for Explore and publish it. Package name, description, title and version, icon, README, screenshots, an interactive preview, a privacy check, and deploy, verify and publish, for Apps v1 and Apps v2.",
              "name": "app-publishing",
              "revision": "<id:3>",
              "version": "<id:2>",
            },
            {
              "app": {
                "id": "<id:1>",
                "name": "Executor",
                "slug": "executor",
              },
              "description": "Call Executor app tools from execute. Search and signatures, slugs and accounts, unavailable apps, account connections, approvals and resume, limits and errors.",
              "name": "code-mode",
              "revision": "<id:3>",
              "version": "<id:2>",
            },
            {
              "app": {
                "id": "<id:1>",
                "name": "Executor",
                "slug": "executor",
              },
              "description": "Start here. What Executor is, how to find and call app tools with search, call and execute, when to build an app, and when to send feedback.",
              "name": "executor",
              "revision": "<id:3>",
              "version": "<id:2>",
            },
          ],
          "unavailableApps": [],
        }
      `);
    }),
  "reads-the-app-publishing-skill": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const mcp = yield* host.mcp;
      const read = yield* mcp.callTool("skills", { app: "executor", name: "app-publishing" });
      expect(read).toMatchObject({ isError: false });
      const { content } = (read as { readonly structuredContent: { readonly content: string } })
        .structuredContent;
      for (const part of [
        "name: app-publishing",
        "Apps v1",
        "Apps v2",
        "ui/icon.svg",
        "defineApp",
        "README.md",
        "ui/public/screenshots/",
        "preview.ts",
        'import * as Preview from "apps/preview"',
        "executor apps publish",
      ])
        expect(content).toContain(part);
      const entry = yield* mcp.callTool("skills", { app: "executor", name: "executor" });
      expect(
        (entry as { readonly structuredContent: { readonly content: string } }).structuredContent
          .content,
      ).toContain("`app-publishing` before you polish or publish an app for Explore");
    }),
});

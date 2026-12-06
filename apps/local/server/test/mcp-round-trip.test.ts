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
});

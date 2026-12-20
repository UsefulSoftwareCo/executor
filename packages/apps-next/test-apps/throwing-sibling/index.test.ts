import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

const listed = (tested: Testing.TestApp, method: string, executor = false) =>
  Effect.gen(function* () {
    const response = yield* tested.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          ...(executor
            ? {
                "x-executor-call": JSON.stringify({
                  kind: "internal",
                  via: "listing",
                  readsUnavailableParts: true,
                }),
              }
            : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "throwing-sibling", version: "1" },
            },
          },
        }),
      }),
      { as: "u1" },
    );
    return (yield* Effect.promise(() => response.json())) as {
      readonly result?: Record<string, ReadonlyArray<Record<string, unknown>>>;
      readonly error?: unknown;
    };
  });

it.effect(
  "a part whose listing throws is left out of each listing, logged with its cause, and its siblings' tools, prompts, resources, templates and skills are listed",
  () =>
    Effect.gen(function* () {
      const tested = yield* Testing.make(app, { print: "none" });
      expect((yield* tested.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual(["ping"]);
      const prompts = yield* listed(tested, "prompts/list");
      expect(prompts.result?.["prompts"]?.map((prompt) => prompt["name"])).toEqual(["greet"]);
      const resources = yield* listed(tested, "resources/list");
      expect(resources.result?.["resources"]?.map((resource) => resource["uri"])).toEqual([
        "memo://notes/1",
      ]);
      const templates = yield* listed(tested, "resources/templates/list");
      expect(
        templates.result?.["resourceTemplates"]?.map((template) => template["uriTemplate"]),
      ).toEqual(["memo://notes/{id}"]);
      expect((yield* tested.listSkills({ as: "u1" })).map((skill) => skill.uri)).toEqual([
        "skill://refunds/SKILL.md",
      ]);
      const marked = yield* listed(tested, "tools/list", true);
      expect(
        marked.result?.["tools"]?.map((tool) => [tool["name"], tool["description"] ?? null]),
      ).toEqual([
        ["ping", null],
        ["throwing.unavailable", "The tools named throwing did not list"],
      ]);
      expect(JSON.stringify(marked)).not.toContain("the catalog threw");
      const defects = (yield* tested.logs).filter(
        (line) => line.level === "Error" && JSON.stringify(line).includes("the catalog threw"),
      );
      expect(defects.length).toBeGreaterThanOrEqual(5);
    }).pipe(Effect.scoped),
);

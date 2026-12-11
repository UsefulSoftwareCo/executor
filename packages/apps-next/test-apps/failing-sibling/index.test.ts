import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

const listed = (tested: Testing.TestApp, method: string) =>
  Effect.gen(function* () {
    const response = yield* tested.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "failing-sibling", version: "1" },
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

it.effect("one catalog that cannot list leaves its siblings' skills, resources and templates", () =>
  Effect.gen(function* () {
    const tested = yield* Testing.make(app);
    const skills = yield* tested.listSkills({ as: "u1" });
    expect(skills.map((skill) => skill.uri)).toEqual(["skill://refunds/SKILL.md"]);
    const resources = yield* listed(tested, "resources/list");
    expect(resources.result?.["resources"]?.map((resource) => resource["uri"])).toEqual([
      "memo://notes/1",
    ]);
    const templates = yield* listed(tested, "resources/templates/list");
    expect(
      templates.result?.["resourceTemplates"]?.map((template) => template["uriTemplate"]),
    ).toEqual(["memo://notes/{id}"]);
  }).pipe(Effect.scoped),
);

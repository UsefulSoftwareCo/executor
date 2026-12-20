import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

it.effect("remembers a note for each member separately", () =>
  Effect.gen(function* () {
    const myApp = yield* Testing.make(app, {
      migrations: new URL("./migrations", import.meta.url),
    });
    expect((yield* myApp.callTool("remember", { text: "a" }, { as: "u1" })).structured).toEqual({
      notes: 1,
    });
    expect((yield* myApp.callTool("remember", { text: "b" }, { as: "u1" })).structured).toEqual({
      notes: 2,
    });
    expect((yield* myApp.callTool("remember", { text: "c" }, { as: "u2" })).structured).toEqual({
      notes: 1,
    });
    expect((yield* myApp.fetch("/mcp", { init: { method: "POST" } })).status).toBe(401);
  }).pipe(Effect.scoped),
);

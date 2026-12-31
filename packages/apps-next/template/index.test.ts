import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

const start = Testing.make(app, { migrations: new URL("./migrations", import.meta.url) });

it.effect("keeps each member's tasks apart", () =>
  Effect.gen(function* () {
    const tasks = yield* start;
    const milk = { id: 1, title: "Buy milk", done: false };
    const added = yield* tasks.callTool("add_task", { title: "Buy milk" }, { as: "u1" });
    expect(added.structured).toEqual(milk);
    expect((yield* tasks.callTool("list_tasks", {}, { as: "u1" })).structured).toEqual([milk]);
    expect((yield* tasks.callTool("list_tasks", {}, { as: "u2" })).structured).toEqual([]);

    const other = yield* tasks.callTool("set_done", { id: 1, done: true }, { as: "u2" });
    expect(other.isError).toBe(true);
    expect(other.text).toContain("You have no task 1.");
    const done = yield* tasks.callTool("set_done", { id: 1, done: true }, { as: "u1" });
    expect(done.structured).toEqual({ ...milk, done: true });
  }).pipe(Effect.scoped),
);

it.effect("serves the page's API to signed-in members only", () =>
  Effect.gen(function* () {
    const tasks = yield* start;
    const send = (method: string, path: string, body: unknown) =>
      tasks.fetch(path, {
        as: "u1",
        init: {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      });
    expect((yield* send("POST", "/api/tasks", { title: "Buy milk" })).status).toBe(200);
    expect((yield* send("PATCH", "/api/tasks/1", { done: true })).status).toBe(200);
    expect((yield* send("PATCH", "/api/tasks/2", { done: true })).status).toBe(404);
    const list = yield* tasks.fetch("/api/tasks", { as: "u1" });
    expect(yield* Effect.promise(() => list.json())).toEqual([
      { id: 1, title: "Buy milk", done: true },
    ]);
    expect((yield* tasks.fetch("/api/tasks")).status).toBe(401);
  }).pipe(Effect.scoped),
);

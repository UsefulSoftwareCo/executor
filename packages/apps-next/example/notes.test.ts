import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

const notes = Testing.make(app, { migrations: new URL("./migrations", import.meta.url) });

const runs = (testApp: Testing.TestApp, kind: string) =>
  Effect.map(
    testApp.sql<{
      kind: string;
      detail: string;
    }>`SELECT kind, detail FROM runs WHERE kind = ${kind} ORDER BY id`,
    (rows) => rows.map((row) => row.detail),
  ).pipe(Effect.orDie);

it.effect("a member adds a note and sees only their own", () =>
  Effect.gen(function* () {
    const testApp = yield* notes;
    const added = yield* testApp.callTool("add_note", { text: "buy milk" }, { as: "u1" });
    expect(added.structured).toMatchObject({ text: "buy milk" });
    const mine = yield* testApp.callTool("list_notes", {}, { as: "u1" });
    expect(mine.structured).toMatchObject([{ text: "buy milk" }]);
    const theirs = yield* testApp.callTool("list_notes", {}, { as: "u2" });
    expect(theirs.structured).toEqual([]);
    expect((yield* testApp.fetch("/mcp", { init: { method: "POST" } })).status).toBe(401);
  }).pipe(Effect.scoped),
);

it.effect("the scheduled job runs when the clock reaches its slot", () =>
  Effect.gen(function* () {
    const testApp = yield* notes;
    expect(yield* runs(testApp, "tick")).toEqual([]);
    yield* testApp.advance("10 seconds");
    expect((yield* runs(testApp, "tick")).length).toBe(1);
    for (const _ of [1, 2, 3]) yield* testApp.advance("10 seconds");
    expect((yield* runs(testApp, "tick")).length).toBe(4);
  }).pipe(Effect.scoped),
);

it.effect("a reminder sleeps a whole day and then finishes", () =>
  Effect.gen(function* () {
    const testApp = yield* notes;
    yield* testApp.callTool("start_reminder", { id: "r1", seconds: 86_400 }, { as: "u1" });
    yield* testApp.settle;
    expect(yield* runs(testApp, "reminder-started")).toEqual(["r1"]);
    yield* testApp.advance("23 hours");
    expect(yield* runs(testApp, "reminder-finished")).toEqual([]);
    yield* testApp.advance("1 hour");
    expect(yield* runs(testApp, "reminder-finished")).toEqual(["r1"]);
  }).pipe(Effect.scoped),
);

it.effect("clearing notes asks first, and acts only on a yes", () =>
  Effect.gen(function* () {
    const testApp = yield* notes;
    yield* testApp.callTool("add_note", { text: "old" }, { as: "u1" });
    const asked = yield* testApp.callTool("clear_notes", {}, { as: "u1" });
    expect(asked.resultType).toBe("input_required");
    expect(asked.questions["q0"]?.message).toBe("Delete all your notes?");
    const answered = yield* testApp.callTool(
      "clear_notes",
      {},
      {
        as: "u1",
        requestState: asked.requestState,
        answers: { q0: { action: "accept", content: { confirm: true } } },
      },
    );
    expect(answered.structured).toBe("Deleted 1 notes");
    expect((yield* testApp.callTool("list_notes", {}, { as: "u1" })).structured).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("the webhook is public and nothing else is", () =>
  Effect.gen(function* () {
    const testApp = yield* notes;
    const ping = yield* testApp.fetch("/webhooks/ping", {
      init: { method: "POST", body: "hello" },
    });
    expect(ping.status).toBe(200);
    expect(yield* runs(testApp, "webhook")).toEqual(["hello"]);
    for (const path of ["/runs", "/me", "/mcp", "/webhooks/other"]) {
      expect((yield* testApp.fetch(path)).status).toBe(401);
    }
  }).pipe(Effect.scoped),
);

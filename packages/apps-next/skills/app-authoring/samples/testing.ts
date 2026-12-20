// #region testing
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./server.ts";

it.effect("a member adds an item and sees only their own", () =>
  Effect.gen(function* () {
    const items = yield* Testing.make(app, {
      migrations: new URL("./migrations", import.meta.url),
      settings: { TIME_ZONE: "UTC" },
    });
    const added = yield* items.callTool("add_item", { title: "milk" }, { as: "u1" });
    expect(added.structured).toMatchObject({ title: "milk" });
    expect((yield* items.callTool("list_items", {}, { as: "u2" })).structured).toEqual([]);
    // Move the clock: scheduled jobs and sleeping workflows that came due run now.
    yield* items.advance("1 day");
  }).pipe(Effect.scoped),
);
// #endregion testing

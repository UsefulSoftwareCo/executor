import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import * as Events from "../../src/internal/events.ts";
import { app } from "./index.ts";

it.effect(
  "an event keeps the build that emitted it, and an outbox from before the build was kept gains the column with its rows unchanged",
  () =>
    Effect.gen(function* () {
      const test = yield* Testing.make(app, {
        migrations: new URL("./migrations", import.meta.url),
      });
      yield* test.sql.unsafe(
        `CREATE TABLE ${Events.OUTBOX} (seq INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, event_id TEXT NOT NULL, occurred_at INTEGER NOT NULL, data TEXT NOT NULL, member TEXT, UNIQUE (name, event_id))`,
      );
      yield* test.sql.unsafe(
        `INSERT INTO ${Events.OUTBOX} (name, event_id, occurred_at, data, member) VALUES ('issue.opened', 'earlier', 1, '{"repo":"acme/api","number":0,"title":"Earlier"}', 'u1')`,
      );
      Events.emittingBuild.current = "build-a";
      yield* test.callTool(
        "open_issue",
        { repo: "acme/api", number: 1, title: "Broken", fail: false },
        { as: "u1" },
      );
      Events.emittingBuild.current = "build-b";
      const rows = yield* test.sql<{ readonly event_id: string; readonly build: string | null }>`
        SELECT event_id, build FROM ${test.sql(Events.OUTBOX)} ORDER BY seq`;
      expect(rows).toEqual([
        { event_id: "earlier", build: null },
        { event_id: "acme/api#1", build: "build-a" },
      ]);
    }).pipe(
      Effect.ensuring(Effect.sync(() => void (Events.emittingBuild.current = null))),
      Effect.scoped,
    ),
);

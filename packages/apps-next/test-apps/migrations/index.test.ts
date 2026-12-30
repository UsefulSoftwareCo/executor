import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Exit } from "effect";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { app } from "./index.ts";

it.effect("a .sql migration runs every statement: semicolons in strings, comments, a trigger", () =>
  Effect.gen(function* () {
    const notes = yield* Testing.make(app, { migrations: new URL("./good", import.meta.url) });
    const response = yield* notes.fetch("/notes", { as: "u1", init: { method: "POST" } });
    expect(yield* Effect.promise(() => response.json())).toEqual({
      notes: [{ text: "first; with a semicolon" }, { text: "second" }],
      log: [
        { note_id: 2, event: "added" },
        { note_id: 2, event: "counted" },
      ],
      indexes: [{ name: "note_log_note" }],
    });
  }).pipe(Effect.scoped),
);

it.effect("a migration that fails part-way applies nothing and is not recorded", () =>
  Effect.gen(function* () {
    const database = path.join(mkdtempSync(path.join(tmpdir(), "apps-migrations-")), "app.db");
    const migrations = new URL("./broken", import.meta.url);
    for (const _ of [1, 2]) {
      const started = yield* Effect.exit(
        Effect.scoped(Testing.make(app, { migrations, database })),
      );
      expect(Exit.isFailure(started)).toBe(true);
    }
    const db = new DatabaseSync(database);
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('notes', 'note_log')",
      )
      .all();
    const recorded = db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
      )
      .get() as { n: number };
    const applied =
      recorded.n === 0 ? [] : db.prepare("SELECT migration_id FROM effect_sql_migrations").all();
    db.close();
    expect(tables).toEqual([]);
    expect(applied).toEqual([]);
  }),
);

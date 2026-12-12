import { expect, it } from "@effect/vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import * as Preview from "apps/preview";
import { Context, Effect, Exit, Layer, Scope, Stream } from "effect";
import { HttpClient, HttpClientError } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { SqlClient } from "effect/sql";
import { readFileSync } from "node:fs";
import { app } from "./index.ts";
import config, { MAYA } from "./preview.ts";

const migrations = {
  "0001_notes": readFileSync(new URL("./migrations/0001_notes.sql", import.meta.url), "utf8"),
};

const sqlite3 = Effect.promise(() => sqlite3InitModule());

const start = (overrides: Partial<Preview.PreviewConfig<unknown, unknown>> = {}) =>
  Effect.flatMap(sqlite3, (loaded) =>
    Preview.make(app, { config: { ...config, ...overrides }, migrations, sqlite3: loaded }),
  );

const json = (preview: Preview.PreviewApp, path: string, init?: RequestInit) =>
  Effect.promise(async () => {
    const response = await preview.fetch(new Request(`${Preview.PREVIEW_ORIGIN}${path}`, init));
    return { status: response.status, body: (await response.json()) as unknown };
  });

const texts = (body: unknown) =>
  (body as ReadonlyArray<{ readonly text: string }>).map((n) => n.text);

it.effect("seeds through its Effect before the app starts, as the configured person", () =>
  Effect.gen(function* () {
    const preview = yield* start();
    const listed = yield* json(preview, "/api/notes");
    expect(listed.status).toBe(200);
    expect(texts(listed.body)).toEqual([
      "Plan the spring launch",
      "Draft the onboarding email",
      "Review the launch checklist with Leo",
    ]);
    expect(preview.session.user).toEqual(MAYA);
    const seeded = yield* preview.sql<{ value: string }>`SELECT value FROM apps_key_value`;
    expect(seeded.length).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("searches the seeded notes with FTS5", () =>
  Effect.gen(function* () {
    const preview = yield* start();
    const found = yield* json(preview, "/api/notes?q=launch");
    expect(texts(found.body).sort()).toEqual([
      "Plan the spring launch",
      "Review the launch checklist with Leo",
    ]);
    yield* json(preview, "/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Launch party playlist" }),
    });
    const again = yield* json(preview, "/api/notes?q=playlist");
    expect(texts(again.body)).toEqual(["Launch party playlist"]);
  }).pipe(Effect.scoped),
);

it.effect("starts the clock at now, and the seed's times relative to it", () =>
  Effect.gen(function* () {
    const preview = yield* start();
    const start_ = Date.UTC(2026, 2, 1, 9);
    const listed = yield* json(preview, "/api/notes");
    const times = (listed.body as ReadonlyArray<{ readonly created_at: number }>).map(
      (note) => note.created_at,
    );
    expect(times).toEqual([start_ - 3 * 3_600_000, start_ - 2 * 3_600_000, start_ - 3_600_000]);
    const added = yield* json(preview, "/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Later" }),
    });
    const at = (added.body as { readonly created_at: number }).created_at;
    expect(at).toBeGreaterThanOrEqual(start_);
    expect(at).toBeLessThan(start_ + 60_000);
  }).pipe(Effect.scoped),
);

it.effect("reads settings, and linked accounts reach only the preview's http", () =>
  Effect.gen(function* () {
    const preview = yield* start();
    const profile = yield* json(preview, "/api/profile");
    expect(profile.body).toEqual({ greeting: "Welcome back", github: "maya-chen" });
    const unlinked = yield* start({ tokens: {} });
    expect((yield* json(unlinked, "/api/profile")).body).toEqual({
      greeting: "Welcome back",
      github: null,
    });
    const offline = yield* start({ http: undefined });
    expect((yield* json(offline, "/api/profile")).body).toEqual({
      greeting: "Welcome back",
      github: null,
    });
  }).pipe(Effect.scoped),
);

it.effect("refuses an unanswered request with an HttpClientError, never the network", () =>
  Effect.gen(function* () {
    const refused = yield* HttpClient.get("https://example.com/").pipe(
      Effect.provideService(HttpClient.HttpClient, Preview.offline),
      Effect.flip,
    );
    expect(refused).toBeInstanceOf(HttpClientError.HttpClientError);
    expect(refused.reason._tag).toBe("TransportError");
    const unanswered = yield* HttpClient.get("https://api.github.com/other").pipe(
      Effect.provideService(HttpClient.HttpClient, config.http!),
      Effect.flip,
    );
    expect(unanswered.reason._tag).toBe("TransportError");
  }),
);

it.effect("gives the seed the key-value store, settings and http", () =>
  Effect.gen(function* () {
    const seen: Array<string> = [];
    const preview = yield* start({
      seed: Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        yield* store.set("first", "1");
        const response = yield* HttpClient.get("https://api.github.com/user", {
          headers: { authorization: "Bearer preview-token" },
        });
        seen.push(String(response.status));
      }),
    });
    expect(seen).toEqual(["200"]);
    const listed = yield* json(preview, "/api/notes");
    expect(listed.body).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("starts from the seed again after a reset", () =>
  Effect.gen(function* () {
    const first = yield* Scope.make();
    const before = yield* start().pipe(Scope.provide(first));
    yield* json(before, "/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Scratch" }),
    });
    expect(texts((yield* json(before, "/api/notes")).body)).toContain("Scratch");
    yield* Scope.close(first, Exit.void);
    const after = yield* start();
    expect(texts((yield* json(after, "/api/notes")).body)).not.toContain("Scratch");
    expect(texts((yield* json(after, "/api/notes")).body).length).toBe(3);
  }).pipe(Effect.scoped),
);

class Greeting extends Context.Service<Greeting, { readonly text: string }>()(
  "preview-notes/Greeting",
) {}

it.effect("builds its layer over the preview's services, for the seed and the app", () =>
  Effect.gen(function* () {
    const preview = yield* start({
      layer: Layer.effect(
        Greeting,
        Effect.map(SqlClient.SqlClient, () => ({ text: "From the layer" })),
      ),
      seed: Effect.gen(function* () {
        const greeting = yield* Greeting;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO notes (user_id, text, created_at) VALUES (${MAYA.id}, ${greeting.text}, 0)`;
      }),
    });
    expect(texts((yield* json(preview, "/api/notes")).body)).toEqual(["From the layer"]);
  }).pipe(Effect.scoped),
);

it.effect("calls an http factory fresh on each boot and matches live SqliteWasm semantics", () =>
  Effect.gen(function* () {
    const httpFactory = () => {
      let count = 0;
      return Preview.respond(() => Response.json({ login: `run-${++count}` }));
    };
    const first = yield* start({ http: httpFactory });
    expect((yield* json(first, "/api/profile")).body).toEqual({
      greeting: "Welcome back",
      github: "run-1",
    });
    const second = yield* start({ http: httpFactory });
    expect((yield* json(second, "/api/profile")).body).toEqual({
      greeting: "Welcome back",
      github: "run-1",
    });
    const emptyRaw = yield* second.sql`SELECT * FROM notes WHERE id = -1`.raw;
    expect(emptyRaw).toEqual([]);
    const streamError = yield* Stream.runCollect(
      second.sql`SELECT * FROM missing_table`.stream,
    ).pipe(Effect.flip);
    expect(streamError._tag).toBe("SqlError");
  }).pipe(Effect.scoped),
);

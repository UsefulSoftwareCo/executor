import * as Preview from "apps/preview";
import { Clock, Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import { SqlClient } from "effect/sql";

const HOUR = 3_600_000;

export const MAYA = { id: "maya", name: "Maya Chen", email: "maya@northwind.example" };

export default Preview.define({
  session: MAYA,
  now: Date.UTC(2026, 2, 1, 9),
  settings: { GREETING: "Welcome back" },
  tokens: { "github:maya": "preview-token" },
  http: Preview.respond((request) =>
    request.url === "https://api.github.com/user" &&
    request.headers.get("authorization") === "Bearer preview-token"
      ? Response.json({ login: "maya-chen" })
      : undefined,
  ),
  seed: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    const notes = [
      "Plan the spring launch",
      "Draft the onboarding email",
      "Review the launch checklist with Leo",
    ];
    for (const [index, text] of notes.entries())
      yield* sql`INSERT INTO notes (user_id, text, created_at)
        VALUES (${MAYA.id}, ${text}, ${now - (notes.length - index) * HOUR})`;
    const store = yield* KeyValueStore.KeyValueStore;
    yield* store.set("seeded", "yes");
  }),
});

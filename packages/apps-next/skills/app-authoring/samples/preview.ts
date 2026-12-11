// #region preview
import * as Preview from "apps/preview";
import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

export default Preview.define({
  session: { id: "maya", name: "Maya Chen", email: "maya@example.com" },
  settings: { GREETING: "Welcome" },
  tokens: { "github:maya": "demo-token" },
  http: Preview.respond((request) =>
    request.url === "https://api.github.com/user" ? Response.json({ login: "maya" }) : undefined,
  ),
  seed: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO items (user_id, title, created_at) VALUES (${"maya"}, ${"Plan the launch"}, ${now})`;
  }),
});
// #endregion preview

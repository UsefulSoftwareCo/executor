import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { friend, setup, texts } from "./fixture.ts";

const json = (response: Response) => Effect.promise(() => response.json() as Promise<unknown>);

it.effect("the page's API reads from the copy and sends through X", () =>
  Effect.gen(function* () {
    const { x, dms } = yield* setup();
    const listed = yield* dms.fetch("/api/conversations", { as: "u1" });
    expect(listed.status).toBe(200);
    expect(yield* json(listed)).toMatchObject([{ conversation_id: "1001-2002", messages: 5 }]);
    const sent = yield* dms.fetch("/api/messages", {
      as: "u1",
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ participant_id: friend.id, text: "from the page" }),
      },
    });
    expect(sent.status).toBe(200);
    const thread = yield* dms.fetch("/api/conversations/1001-2002/messages", { as: "u1" });
    expect(texts(yield* json(thread)).slice(-1)).toEqual(["from the page"]);
    expect(x.ledger.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      "GET /2/users/me",
      "GET /2/dm_events",
      "POST /2/dm_conversations/with/2002/messages",
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "the page's API tells a member with no X account to link it, and nobody signed in is refused",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup();
      const unlinked = yield* dms.fetch("/api/conversations", { as: "u2" });
      expect(unlinked.status).toBe(409);
      expect(yield* json(unlinked)).toMatchObject({ _tag: "NotLinked" });
      expect((yield* dms.fetch("/api/conversations")).status).toBe(401);
      expect(x.ledger).toEqual([]);
    }).pipe(Effect.scoped),
);

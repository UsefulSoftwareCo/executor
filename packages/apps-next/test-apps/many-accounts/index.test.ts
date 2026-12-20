import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { accounts, app, linkedIds } from "./index.ts";

const service = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      request.url.endsWith("/me")
        ? Response.json({ id: `me-of-${request.headers["authorization"]?.slice(7) ?? ""}` })
        : new Response(null, { status: 404 }),
    ),
  ),
);

const start = Testing.make(app, {
  http: service,
  tokens: {
    "mail:u1#work": { token: "t-work", label: "Work" },
    "mail:u1#home": { token: "t-home", label: "Home" },
    "mail:u2#other": { token: "t-other", label: "Other" },
    "calendar:u1": "t-calendar",
    "shared#a": { token: "t-a", label: "A" },
    "shared#b": { token: "t-b", label: "B" },
  },
});

it.effect("a many slot lists each of the caller's own accounts with its id and label", () =>
  Effect.gen(function* () {
    const test = yield* start;
    const listed = yield* test.callTool("mailboxes", {}, { as: "u1" });
    expect(listed.isError).toBe(false);
    expect(listed.structured).toEqual([
      { id: "work", label: "Work" },
      { id: "home", label: "Home" },
    ]);
    const other = yield* test.callTool("mailboxes", {}, { as: "u2" });
    expect(other.structured).toEqual([{ id: "other", label: "Other" }]);
    const nobody = yield* test.callTool("mailboxes", {}, { as: "u3" });
    expect(nobody.structured, "none linked yet is an empty list").toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("pick uses the token of the account it names, and refuses another member's", () =>
  Effect.gen(function* () {
    const test = yield* start;
    const work = yield* test.callTool("who_is", { accountId: "work" }, { as: "u1" });
    expect(work.structured).toBe("me-of-t-work");
    const home = yield* test.callTool("who_is", { accountId: "home" }, { as: "u1" });
    expect(home.structured).toBe("me-of-t-home");
    const theirs = yield* test.callTool("who_is", { accountId: "other" }, { as: "u1" });
    expect(theirs.isError).toBe(true);
    expect(theirs.text).toBe("No mail account other is linked for user:u1.");
  }).pipe(Effect.scoped),
);

it.effect("a many app slot is every account the app linked", () =>
  Effect.gen(function* () {
    const test = yield* start;
    const shared = yield* test.callTool("shared", {}, { as: "u1" });
    expect(shared.structured).toEqual([
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("all streams every member's accounts in a many slot, each with its id", () =>
  Effect.gen(function* () {
    const test = yield* start;
    const every = yield* test.callTool("everyone", {}, { as: "u1" });
    expect(every.structured).toEqual([
      { id: "work", userId: "u1" },
      { id: "home", userId: "u1" },
      { id: "other", userId: "u2" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("each account's hooks get that account's own id", () =>
  Effect.gen(function* () {
    linkedIds.length = 0;
    const test = yield* start;
    yield* test.link("mail:u1#work");
    yield* test.link("mail:u1#home");
    yield* test.unlink("mail:u1#work");
    expect(linkedIds).toEqual([
      { kind: "link", id: "work" },
      { kind: "link", id: "home" },
      { kind: "unlink", id: "work" },
    ]);
    const left = yield* test.callTool("mailboxes", {}, { as: "u1" });
    expect(left.structured, "unlinking one leaves the other").toEqual([
      { id: "home", label: "Home" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("a single slot beside it is unchanged: one account, no list", () =>
  Effect.gen(function* () {
    yield* start;
    expect(accounts.user.calendar.name).toBe("calendar");
    expect(accounts.user.mail.name).toBe("mail");
  }).pipe(Effect.scoped),
);

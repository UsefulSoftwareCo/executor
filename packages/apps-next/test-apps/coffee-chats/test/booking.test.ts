import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "../index.ts";
import { googleStandIn, type Owner } from "./google-stand-in.ts";

const owner = (): Owner => ({
  calendarToken: "calendar-token",
  gmailToken: "gmail-token",
  events: [
    {
      id: "private1",
      summary: "Dentist",
      start: "1970-01-01T02:00:00.000Z",
      end: "1970-01-01T03:00:00.000Z",
      attendees: [],
    },
  ],
  sent: [],
});

const settings = {
  OWNER_NAME: "Ada",
  TIME_ZONE: "UTC",
  WORKING_HOURS: "00:00-24:00",
  SLOT_MINUTES: "60",
  DAYS_AHEAD: "2",
  MIN_NOTICE: "1 hour",
  REMINDER_LEAD: "1 day",
};

const make = (calendar: Owner) =>
  Testing.make(app, {
    http: googleStandIn(calendar),
    tokens: { calendar: calendar.calendarToken, gmail: calendar.gmailToken },
    settings,
    now: 0,
    migrations: new URL("../migrations", import.meta.url),
  });

interface Offered {
  readonly owner: string;
  readonly slots: ReadonlyArray<{ readonly start: string }>;
}

const json = (response: Response) => Effect.promise(() => response.json() as Promise<Offered>);

it.effect(
  "an outsider sees only free times, books one, and gets a confirmation and a reminder the day before",
  () =>
    Effect.gen(function* () {
      const calendar = owner();
      const chats = yield* make(calendar);

      const listed = yield* json(yield* chats.fetch("/api/public/slots"));
      expect(listed.owner).toBe("Ada");
      expect(JSON.stringify(listed)).not.toContain("Dentist");
      const starts: Array<string> = listed.slots.map((slot) => slot.start);
      expect(starts[0]).toBe("1970-01-01T01:00:00.000Z");
      expect(starts).not.toContain("1970-01-01T02:00:00.000Z");

      const chosen = "1970-01-02T12:00:00.000Z";
      const booked = yield* chats.fetch("/api/public/bookings", {
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            start: chosen,
            name: "Grace",
            email: "grace@example.com",
            topic: "Compilers",
          }),
        },
      });
      expect(booked.status).toBe(201);
      yield* chats.settle;
      expect(calendar.events.at(-1)).toMatchObject({
        summary: "Coffee chat with Grace",
        start: chosen,
        attendees: ["grace@example.com"],
      });
      expect(calendar.sent.map((mail) => mail.subject)).toEqual([
        expect.stringContaining("Coffee chat with Ada"),
      ]);

      const again = yield* chats.fetch("/api/public/bookings", {
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ start: chosen, name: "Someone", email: "someone@example.com" }),
        },
      });
      expect(again.status).toBe(409);
      expect(
        (yield* json(yield* chats.fetch("/api/public/slots"))).slots.map(
          (slot: { start: string }) => slot.start,
        ),
      ).not.toContain(chosen);

      yield* chats.advance("11 hours");
      expect(calendar.sent).toHaveLength(1);
      yield* chats.advance("1 hour");
      expect(calendar.sent.map((mail) => mail.subject)).toEqual([
        expect.stringContaining("Coffee chat with Ada"),
        expect.stringContaining("Reminder"),
      ]);
    }).pipe(Effect.scoped),
);

it.effect("a cancelled chat leaves the calendar and sends no reminder", () =>
  Effect.gen(function* () {
    const calendar = owner();
    const chats = yield* make(calendar);
    yield* chats.fetch("/api/public/bookings", {
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          start: "1970-01-02T12:00:00.000Z",
          name: "Grace",
          email: "grace@example.com",
        }),
      },
    });
    yield* chats.settle;
    const [booking] = (yield* chats.callTool("list_bookings", {}, { as: "owner" }))
      .structured as Array<{ id: string }>;
    const cancelled = yield* chats.callTool(
      "cancel_booking",
      { bookingId: booking!.id },
      { as: "owner" },
    );
    expect(cancelled.structured).toMatchObject({ status: "cancelled" });
    expect(calendar.events.map((event) => event.id)).toEqual(["private1"]);
    yield* chats.advance("2 days");
    expect(calendar.sent).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "a time listed as free that has since come inside the notice is refused as too soon, not as taken",
  () =>
    Effect.gen(function* () {
      const chats = yield* make(owner());
      const first = (yield* json(yield* chats.fetch("/api/public/slots"))).slots[0]!.start;
      expect(first).toBe("1970-01-01T01:00:00.000Z");
      yield* chats.advance("30 minutes");
      const late = yield* chats.fetch("/api/public/bookings", {
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ start: first, name: "Grace", email: "grace@example.com" }),
        },
      });
      expect(late.status).toBe(409);
      expect(yield* Effect.promise(() => late.json())).toEqual({
        error: "That time is now too soon to book. Pick a later one.",
      });
    }).pipe(Effect.scoped),
);

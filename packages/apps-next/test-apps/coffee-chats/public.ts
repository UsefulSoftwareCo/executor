import { Access } from "apps";
import { Clock, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { accounts } from "./accounts.ts";
import * as Bookings from "./booking.ts";
import * as Google from "./google-api.ts";
import { bookingPage } from "./page.ts";
import { freeSlots, rules, window } from "./schedule.ts";

export const access = Access.declare({
  public: ["/book", "/api/public/slots", "/api/public/bookings"],
});

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status });

const openSlots = Effect.gen(function* () {
  const current = yield* rules;
  const now = yield* Clock.currentTimeMillis;
  const calendar = yield* accounts.app.calendar;
  const taken = [
    ...(yield* Google.busy(calendar, window(current, now))),
    ...(yield* Bookings.booked),
  ];
  return { current, now, slots: freeSlots(current, now, taken) };
});

const unavailable = (error: { readonly _tag: string; readonly message: string }) =>
  Effect.andThen(
    Effect.logWarning(`booking unavailable: ${error._tag}: ${error.message}`),
    Effect.succeed(json({ error: "Booking is not available right now. Try again later." }, 503)),
  );

const Slots = HttpRouter.add(
  "GET",
  "/api/public/slots",
  openSlots.pipe(
    Effect.map(({ current, slots }) =>
      json({
        owner: current.owner,
        timeZone: current.timeZone,
        minutes: current.slotMillis / 60_000,
        slots: slots.map((slot) => ({
          start: new Date(slot.start).toISOString(),
          end: new Date(slot.end).toISOString(),
        })),
      }),
    ),
    Effect.catchTags({
      SettingInvalid: unavailable,
      GoogleFailed: unavailable,
      NotLinked: unavailable,
      NeedsReconnection: unavailable,
      AccountUnavailable: unavailable,
      SqlError: unavailable,
    }),
  ),
);

const BookingForm = Schema.Struct({
  start: Schema.String,
  name: Bookings.Request.fields.name,
  email: Bookings.Request.fields.email,
  topic: Bookings.Request.fields.topic,
});

const Book = HttpRouter.add(
  "POST",
  "/api/public/bookings",
  Effect.gen(function* () {
    const form = yield* HttpServerRequest.schemaBodyJson(BookingForm);
    const start = Date.parse(form.start);
    const { current, now, slots } = yield* openSlots;
    if (!slots.some((slot) => slot.start === start)) {
      return start < window(current, now).start
        ? json({ error: "That time is now too soon to book. Pick a later one." }, 409)
        : json({ error: "That time is not free. Pick another." }, 409);
    }
    const booked = yield* Bookings.book(current, {
      start,
      name: form.name,
      email: form.email,
      ...(form.topic === undefined ? {} : { topic: form.topic }),
    });
    return json(
      {
        bookingId: booked.bookingId,
        start: new Date(booked.start).toISOString(),
        end: new Date(booked.end).toISOString(),
      },
      201,
    );
  }).pipe(
    Effect.catchTags({
      SchemaError: () =>
        Effect.succeed(json({ error: "Give a time, your name and a valid email." }, 400)),
      HttpServerError: () =>
        Effect.succeed(json({ error: "Give a time, your name and a valid email." }, 400)),
      SlotTaken: (error) => Effect.succeed(json({ error: error.message }, 409)),
      SettingInvalid: unavailable,
      GoogleFailed: unavailable,
      NotLinked: unavailable,
      NeedsReconnection: unavailable,
      AccountUnavailable: unavailable,
      SqlError: unavailable,
    }),
  ),
);

const Page = HttpRouter.add("GET", "/book", Effect.succeed(HttpServerResponse.html(bookingPage)));

export const BookingPage = Layer.mergeAll(Slots, Book, Page);

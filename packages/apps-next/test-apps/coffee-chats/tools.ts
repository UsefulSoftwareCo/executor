import { Effect, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { App } from "apps";
import { HttpClient } from "effect/http";
import { SqlClient } from "effect/sql";
import { WorkflowEngine } from "effect/workflow";
import * as Bookings from "./booking.ts";
import * as Google from "./google-api.ts";

const ListBookings = Tool.make("list_bookings", {
  description: "Every coffee chat booked, with whether its confirmation and reminder have gone",
  success: Schema.Array(Bookings.Booking),
  dependencies: [SqlClient.SqlClient],
}).annotate(Tool.Readonly, true);

class NoSuchBooking extends Schema.TaggedError<NoSuchBooking>()("NoSuchBooking", {
  message: Schema.String,
}) {}

const CancelBooking = Tool.make("cancel_booking", {
  description: "Cancel a booked chat: removes it from the calendar and sends no reminder",
  parameters: Schema.Struct({ bookingId: Schema.String }),
  success: Bookings.Booking,
  failure: Schema.Union([NoSuchBooking, Google.GoogleFailed]),
  dependencies: [SqlClient.SqlClient, HttpClient.HttpClient, WorkflowEngine.WorkflowEngine],
});

const BookingAddress = Tool.make("booking_page", {
  description: "The public address people book a chat at",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

export const Tools = Toolkit.make(ListBookings, CancelBooking, BookingAddress);

export const ToolsLive = Tools.toLayer({
  list_bookings: () => Bookings.list.pipe(Effect.orDie),
  cancel_booking: ({ bookingId }) =>
    Bookings.cancel(bookingId).pipe(
      Effect.catchTags({
        SqlError: Effect.die,
        NotLinked: (error) => Effect.fail(new Google.GoogleFailed({ message: error.message })),
        NeedsReconnection: (error) =>
          Effect.fail(new Google.GoogleFailed({ message: error.message })),
        AccountUnavailable: (error) =>
          Effect.fail(new Google.GoogleFailed({ message: error.message })),
      }),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new NoSuchBooking({ message: `No booking ${bookingId}` })),
          onSome: Effect.succeed,
        }),
      ),
    ),
  booking_page: () => Effect.map(App.url, (url) => `${url}/book`),
});

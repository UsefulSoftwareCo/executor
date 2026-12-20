import { Accounts } from "apps";
import { Clock, Duration, Effect, Option, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { accounts } from "./accounts.ts";
import * as Google from "./google-api.ts";
import { type Rules } from "./schedule.ts";

export const Booking = Schema.Struct({
  id: Schema.String,
  start_at: Schema.Finite,
  end_at: Schema.Finite,
  name: Schema.String,
  email: Schema.String,
  topic: Schema.String,
  event_id: Schema.NullOr(Schema.String),
  status: Schema.String,
  confirmed_at: Schema.NullOr(Schema.Finite),
  reminded_at: Schema.NullOr(Schema.Finite),
  execution_id: Schema.NullOr(Schema.String),
});
export type Booking = typeof Booking.Type;

export const Request = Schema.Struct({
  start: Schema.Finite,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  email: Schema.String.check(Schema.isPattern(/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u)),
  topic: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type Request = typeof Request.Type;

const GoogleError = Schema.Union([
  Accounts.NotLinked,
  Accounts.NeedsReconnection,
  Accounts.AccountUnavailable,
  Google.GoogleFailed,
]);

export const Chat = Workflow.make("Chat", {
  payload: {
    bookingId: Schema.String,
    start: Schema.Finite,
    end: Schema.Finite,
    name: Schema.String,
    email: Schema.String,
    topic: Schema.String,
    owner: Schema.String,
    when: Schema.String,
    leadMillis: Schema.Finite,
  },
  error: GoogleError,
  idempotencyKey: ({ bookingId }) => bookingId,
});

const step = <R>(
  name: string,
  execute: Effect.Effect<void, typeof GoogleError.Type | SqlError.SqlError, R>,
) =>
  Activity.make({
    name,
    error: GoogleError,
    execute: execute.pipe(Effect.catchTag("SqlError", (error) => Effect.die(error))),
  });

export const BookingLive = Chat.toLayer((chat) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* step(
      "add-to-calendar",
      Effect.gen(function* () {
        const calendar = yield* accounts.app.calendar;
        const event = yield* Google.createEvent(calendar, {
          start: chat.start,
          end: chat.end,
          summary: `Coffee chat with ${chat.name}`,
          description: chat.topic,
          attendee: chat.email,
        });
        yield* sql`UPDATE bookings SET event_id = ${event.id}, status = 'booked' WHERE id = ${chat.bookingId}`;
      }),
    );
    yield* step(
      "confirm",
      Effect.gen(function* () {
        const gmail = yield* accounts.app.gmail;
        yield* Google.sendMail(gmail, {
          to: chat.email,
          subject: `Coffee chat with ${chat.owner}: ${chat.when}`,
          body: `Hi ${chat.name},\n\nYou're booked for a coffee chat with ${chat.owner} on ${chat.when}.\n`,
        });
        const now = yield* Clock.currentTimeMillis;
        yield* sql`UPDATE bookings SET confirmed_at = ${now} WHERE id = ${chat.bookingId}`;
      }),
    );
    const decidedAt = yield* Activity.make({
      name: "decided-at",
      success: Schema.Finite,
      execute: Clock.currentTimeMillis,
    });
    const wait = Math.max(0, chat.start - chat.leadMillis - decidedAt);
    if (wait > 0)
      yield* DurableClock.sleep({ name: "until-reminder", duration: Duration.millis(wait) });
    yield* step(
      "remind",
      Effect.gen(function* () {
        const gmail = yield* accounts.app.gmail;
        yield* Google.sendMail(gmail, {
          to: chat.email,
          subject: `Reminder: coffee chat with ${chat.owner}, ${chat.when}`,
          body: `Hi ${chat.name},\n\nA reminder of your coffee chat with ${chat.owner} on ${chat.when}.\n`,
        });
        const now = yield* Clock.currentTimeMillis;
        yield* sql`UPDATE bookings SET reminded_at = ${now} WHERE id = ${chat.bookingId}`;
      }),
    );
  }),
);

export class SlotTaken extends Schema.TaggedError<SlotTaken>()("SlotTaken", {
  message: Schema.String,
}) {}

const describeWhen = (rules: Rules, start: number) =>
  `${new Intl.DateTimeFormat("en-GB", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: rules.timeZone,
  }).format(new Date(start))} (${rules.timeZone})`;

export const book = (rules: Rules, request: Request) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    const bookingId = crypto.randomUUID();
    const end = request.start + rules.slotMillis;
    const inserted = yield* sql<{ id: string }>`
      INSERT INTO bookings (id, start_at, end_at, name, email, topic, status, created_at)
      VALUES (${bookingId}, ${request.start}, ${end}, ${request.name}, ${request.email}, ${request.topic ?? ""}, 'pending', ${now})
      ON CONFLICT (start_at) DO NOTHING
      RETURNING id`;
    if (inserted.length === 0)
      return yield* Effect.fail(new SlotTaken({ message: "That time was just booked" }));
    const executionId = yield* Chat.execute(
      {
        bookingId,
        start: request.start,
        end,
        name: request.name,
        email: request.email,
        topic: request.topic ?? "",
        owner: rules.owner,
        when: describeWhen(rules, request.start),
        leadMillis: rules.leadMillis,
      },
      { discard: true },
    );
    yield* sql`UPDATE bookings SET execution_id = ${executionId} WHERE id = ${bookingId}`;
    return { bookingId, start: request.start, end };
  });

export const list = Effect.flatMap(
  Effect.service(SqlClient.SqlClient),
  (sql) => sql<Booking>`
    SELECT id, start_at, end_at, name, email, topic, event_id, status, confirmed_at, reminded_at, execution_id
    FROM bookings ORDER BY start_at`,
);

export const booked = Effect.map(list, (rows) =>
  rows
    .filter((row) => row.status !== "cancelled")
    .map((row) => ({ start: row.start_at, end: row.end_at })),
);

export const cancel = (bookingId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<Booking>`SELECT * FROM bookings WHERE id = ${bookingId}`;
    const found = Option.fromNullishOr(rows[0]);
    if (Option.isNone(found)) return Option.none<Booking>();
    if (found.value.execution_id !== null) yield* Chat.interrupt(found.value.execution_id);
    if (found.value.event_id !== null) {
      yield* Google.deleteEvent(yield* accounts.app.calendar, found.value.event_id);
    }
    yield* sql`UPDATE bookings SET status = 'cancelled' WHERE id = ${bookingId}`;
    return Option.some({ ...found.value, status: "cancelled" });
  });

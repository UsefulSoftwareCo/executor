import { expect } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Browser } from "./browser.ts";
import { googleEmulator } from "./google-emulator.ts";
import { type AppsHost, appFiles, type fromOutside } from "./google-apps.ts";

const pages = "/dashboard/api/apps-host/apps";

const Slots = Schema.Struct({
  owner: Schema.String,
  timeZone: Schema.String,
  minutes: Schema.Finite,
  slots: Schema.Array(Schema.Struct({ start: Schema.String, end: Schema.String })),
});
const Booked = Schema.Struct({
  bookingId: Schema.String,
  start: Schema.String,
  end: Schema.String,
});
const Booking = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  status: Schema.String,
  event_id: Schema.NullOr(Schema.String),
  confirmed_at: Schema.NullOr(Schema.Finite),
  reminded_at: Schema.NullOr(Schema.Finite),
});
const Sent = Schema.Struct({
  messages: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
});
const SentMessage = Schema.Struct({
  payload: Schema.Struct({
    headers: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  }),
});
const Events = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      summary: Schema.optional(Schema.String),
      attendees: Schema.optional(Schema.Array(Schema.Struct({ email: Schema.String }))),
    }),
  ),
});

const decode =
  <A>(schema: Schema.Codec<A>) =>
  (text: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(Effect.orDie);

export const coffeeChats = (agent: AppsHost) =>
  Effect.gen(function* () {
    const emulator = yield* googleEmulator({
      name: `coffee-${randomUUID().slice(0, 8)}`,
      redirectUri: yield* agent.oauthCallback,
    });
    const ada = { email: `ada-${randomUUID().slice(0, 8)}@example.com`, name: "Ada Lovelace" };
    yield* emulator.addUser(ada);
    const now = Date.now();
    const privateStart = new Date(Math.ceil((now + 5 * 60_000) / 60_000) * 60_000);
    yield* emulator.addEvent(ada.email, {
      summary: "Dentist (private)",
      start: privateStart,
      end: new Date(privateStart.getTime() + 10 * 60_000),
    });
    const oauthClient = yield* agent.saveOAuthClient(emulator);

    const app = yield* agent.deploy("An agent deploys coffee chats through MCP alone", {
      name: "Coffee chats",
      files: yield* appFiles("coffee-chats", emulator),
    });
    yield* agent.evidence.json("coffee-chats-deployed.json", { at: new Date().toISOString() });
    yield* Effect.addFinalizer(() => agent.removeApp(app).pipe(Effect.orDie));
    for (const [name, value] of Object.entries({
      OWNER_NAME: "Ada",
      WORKING_HOURS: "00:00-24:00",
      SLOT_MINUTES: "1",
      DAYS_AHEAD: "1",
      MIN_NOTICE: "30 seconds",
      REMINDER_LEAD: "30 seconds",
    })) {
      const set = yield* agent.send("PUT", `${pages}/${app.id}/settings/${name}`, { value });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
    }
    for (const requirement of ["calendar", "gmail"]) {
      yield* agent.link(emulator, {
        app: app.id,
        oauthClient,
        email: ada.email,
        requirement,
        scope: "app",
        label: `Ada's ${requirement}`,
      });
    }

    yield* agent.addressReady(app);
    const bookingPage = yield* agent.succeeded(Schema.String)(
      "The owner's agent asks where people book",
      app.slug,
      "booking_page",
      {},
    );
    yield* agent.learnOrigin(app, bookingPage);
    const outside = (path: string, init?: Parameters<typeof fromOutside>[3]) =>
      agent.outside(app, path, init);
    const page = yield* outside("/book");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Book a coffee chat");

    const offered = yield* outside("/api/public/slots").pipe(
      Effect.flatMap((reply) =>
        reply.status === 200 ? decode(Slots)(reply.text) : Effect.fail(reply),
      ),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }),
    );
    yield* agent.evidence.json("slots-an-outsider-sees.json", offered);
    expect(offered.owner).toBe("Ada");
    expect(JSON.stringify(offered)).not.toContain("Dentist");
    const starts = offered.slots.map((slot) => Date.parse(slot.start));
    expect(
      starts.some(
        (start) => start >= privateStart.getTime() && start < privateStart.getTime() + 10 * 60_000,
      ),
    ).toBe(false);
    expect(starts.length).toBeGreaterThan(0);

    const initialize = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "coffee-chats-check", version: "1.0.0" },
      },
    });
    const mcpHeaders = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const linkPath = "/_executor/accounts/link?name=calendar&return=%2Fbook";
    const navigation = { "sec-fetch-mode": "navigate", "sec-fetch-site": "none" };
    const browser = yield* Browser;
    yield* agent.signInBrowser;
    const appOrigin = yield* agent.appOrigin(app);
    const signedIn = yield* browser.use(
      "The owner opens the app's account link at its address, signing in there as a person does",
      (page) =>
        page
          .goto(`${appOrigin}${linkPath}`)
          .then(() => page.waitForURL((url) => !url.pathname.startsWith("/app-auth")))
          .then(() => page.url()),
    );
    const ownerCookie = yield* browser.use(
      "The owner's browser holds its session at the app",
      (page) =>
        page
          .context()
          .cookies(appOrigin)
          .then((cookies) => cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ")),
    );
    const ownerSession = yield* outside("/_executor/session", { headers: { cookie: ownerCookie } });
    const ownerLink = yield* outside(linkPath, { headers: { ...navigation, cookie: ownerCookie } });
    const owner = {
      signedIn,
      session: { status: ownerSession.status, text: ownerSession.text },
      link: {
        status: ownerLink.status,
        location:
          typeof ownerLink.headers["location"] === "string" ? ownerLink.headers["location"] : null,
      },
    };
    const outsiderMcp = yield* outside("/mcp", {
      method: "POST",
      headers: mcpHeaders,
      body: initialize,
    });
    const outsiderSession = yield* outside("/_executor/session");
    const outsiderLink = yield* browser.use(
      "An outsider with no session opens the same account link",
      (page) =>
        page
          .context()
          .browser()!
          .newContext()
          .then((fresh) =>
            fresh.request
              .get(`${appOrigin}${linkPath}`, { headers: navigation, maxRedirects: 0 })
              .then((reply) => ({ status: reply.status(), headers: reply.headers() }))
              .finally(() => fresh.close()),
          ),
    );
    const locationOf = (reply: { readonly headers: Record<string, unknown> }) => {
      const location = reply.headers["location"];
      return typeof location === "string" ? location : null;
    };
    const outsider = {
      mcp: { status: outsiderMcp.status, text: outsiderMcp.text },
      session: { status: outsiderSession.status, text: outsiderSession.text },
      link: { status: outsiderLink.status, location: locationOf(outsiderLink) },
    };
    yield* agent.evidence.json("what-an-outsider-is-refused.json", { owner, outsider });
    expect([401, 403], `the outsider's MCP initialize is refused: ${outsider.mcp.text}`).toContain(
      outsider.mcp.status,
    );
    expect(outsider.mcp.text).not.toContain("serverInfo");
    expect(owner.session.status, `the owner reads their session: ${owner.session.text}`).toBe(200);
    expect(outsider.session.status, outsider.session.text).toBe(401);
    expect(outsider.session.text).toContain("NotSignedIn");
    const toSignIn = (location: string | null) =>
      location !== null && new URL(location, appOrigin).pathname.startsWith("/app-auth");
    expect(
      [302, 303],
      `the owner's same link starts linking: ${JSON.stringify(owner.link)}`,
    ).toContain(owner.link.status);
    expect(
      toSignIn(owner.link.location),
      `the owner is not sent to sign in: ${owner.link.location}`,
    ).toBe(false);
    expect(
      toSignIn(outsider.link.location),
      `the outsider's same link is sent to sign in: ${JSON.stringify(outsider.link)}`,
    ).toBe(true);

    const readAt = Date.now();
    const current = yield* outside("/api/public/slots").pipe(
      Effect.flatMap((reply) =>
        reply.status === 200 ? decode(Slots)(reply.text) : Effect.fail(reply),
      ),
    );
    const chosen = current.slots.find((slot) => Date.parse(slot.start) >= readAt + 60_000);
    yield* agent.evidence.json("slot-chosen.json", { readAt: new Date(readAt), chosen });
    if (chosen === undefined)
      return yield* Effect.die(
        `No free time starts a minute after the slots were read: ${JSON.stringify(current.slots.slice(0, 3))}`,
      );
    const leadSeconds = Math.round((Date.parse(chosen.start) - readAt - 20_000) / 1000);
    const lead = yield* agent.send("PUT", `${pages}/${app.id}/settings/REMINDER_LEAD`, {
      value: `${leadSeconds} seconds`,
    });
    expect(lead.status, JSON.stringify(lead.body)).toBe(200);
    yield* agent.evidence.json("reminder-lead.json", {
      leadSeconds,
      dueAt: new Date(readAt + 20_000),
    });
    const booking = (who: string) =>
      outside("/api/public/bookings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          start: chosen.start,
          name: who,
          email: `${who.toLowerCase()}@example.com`,
          topic: "Compilers",
        }),
      });
    const first = yield* booking("Grace");
    if (first.status !== 201) {
      const records = yield* agent.send("GET", `/api/apps/${app.id}/records/calls?limit=50`);
      yield* agent.evidence.json("booking-refused.json", {
        status: first.status,
        reply: first.text,
        records: records.body,
      });
      return yield* Effect.die(`The booking answered ${first.status}: ${first.text}`);
    }
    const booked = yield* decode(Booked)(first.text);
    expect((yield* booking("Someone")).status).toBe(409);

    const listed = (step: string) =>
      agent.succeeded(Schema.Array(Booking))(step, app.slug, "list_bookings", {});
    const reminded = yield* listed("The owner's agent lists bookings").pipe(
      Effect.flatMap((rows) =>
        rows[0]?.reminded_at !== null && rows[0]?.reminded_at !== undefined
          ? Effect.succeed(rows)
          : Effect.fail("not reminded yet" as const),
      ),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 60 }),
    );
    expect(reminded[0]).toMatchObject({
      id: booked.bookingId,
      name: "Grace",
      status: "booked",
    });
    expect(reminded[0]!.confirmed_at).not.toBeNull();
    expect(reminded[0]!.reminded_at!).toBeLessThan(Date.parse(chosen.start));

    const read = yield* emulator.readAs(ada.email);
    const sentList = yield* read("/gmail/v1/users/me/messages?labelIds=SENT").pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Sent)),
    );
    const subjects = yield* Effect.forEach(sentList.messages ?? [], (entry) =>
      read(`/gmail/v1/users/me/messages/${entry.id}?format=metadata`).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SentMessage)),
        Effect.map(
          (message) =>
            message.payload.headers.find((header) => header.name === "Subject")?.value ?? "",
        ),
      ),
    );
    const events = yield* read(
      `/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(new Date(now).toISOString())}`,
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Events)));
    yield* agent.evidence.json("owner-mail-and-calendar.json", {
      subjects,
      events: events.items,
    });
    expect(subjects).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Coffee chat with Ada"),
        expect.stringContaining("Reminder: coffee chat with Ada"),
      ]),
    );
    expect(events.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          summary: "Coffee chat with Grace",
          attendees: [expect.objectContaining({ email: "grace@example.com" })],
        }),
      ]),
    );
  });

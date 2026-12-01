import { Effect, Result } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

export interface CalendarEvent {
  readonly id: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly attendees: ReadonlyArray<string>;
}

export interface Owner {
  readonly calendarToken: string;
  readonly gmailToken: string;
  readonly events: Array<CalendarEvent>;
  readonly sent: Array<{ readonly to: string; readonly subject: string; readonly body: string }>;
}

interface Sent {
  readonly timeMin: string;
  readonly timeMax: string;
  readonly summary: string;
  readonly start: { readonly dateTime: string };
  readonly end: { readonly dateTime: string };
  readonly attendees?: ReadonlyArray<{ readonly email: string }>;
  readonly raw: string;
}

const body = (request: HttpClientRequest.HttpClientRequest): Sent =>
  request.body._tag === "Uint8Array"
    ? (JSON.parse(new TextDecoder().decode(request.body.body)) as Sent)
    : ({} as Sent);

const answer = (owner: Owner, request: HttpClientRequest.HttpClientRequest): Response => {
  const url = new URL(request.url);
  const bearer = request.headers["authorization"];
  if (url.host === "www.googleapis.com") {
    if (bearer !== `Bearer ${owner.calendarToken}`)
      return Response.json({ error: { code: 401 } }, { status: 401 });
    if (request.method === "POST" && url.pathname === "/calendar/v3/freeBusy") {
      const { timeMin, timeMax } = body(request);
      const busy = owner.events
        .filter((event) => event.start < timeMax && event.end > timeMin)
        .map((event) => ({ start: event.start, end: event.end }));
      return Response.json({
        kind: "calendar#freeBusy",
        timeMin,
        timeMax,
        calendars: { primary: { busy } },
      });
    }
    if (request.method === "POST" && url.pathname === "/calendar/v3/calendars/primary/events") {
      const input = body(request);
      const event = {
        id: `evt${owner.events.length + 1}`,
        summary: input.summary,
        start: input.start.dateTime,
        end: input.end.dateTime,
        attendees: (input.attendees ?? []).map((entry) => entry.email),
      };
      owner.events.push(event);
      return Response.json({ ...input, id: event.id, status: "confirmed" });
    }
    const one = /^\/calendar\/v3\/calendars\/primary\/events\/([^/]+)$/u.exec(url.pathname);
    if (request.method === "DELETE" && one !== null) {
      const at = owner.events.findIndex((event) => event.id === one[1]);
      if (at < 0) return Response.json({ error: { code: 410 } }, { status: 410 });
      owner.events.splice(at, 1);
      return new Response(null, { status: 204 });
    }
  }
  if (url.host === "gmail.googleapis.com" && url.pathname === "/gmail/v1/users/me/messages/send") {
    if (bearer !== `Bearer ${owner.gmailToken}`)
      return Response.json({ error: { code: 401 } }, { status: 401 });
    const text = Result.getOrElse(Base64Url.decodeString(body(request).raw), () => "");
    const [head = "", ...rest] = text.split("\r\n\r\n");
    const headers = Object.fromEntries(
      head
        .split("\r\n")
        .map((line) => [
          line.slice(0, line.indexOf(":")).toLowerCase(),
          line.slice(line.indexOf(":") + 1).trim(),
        ]),
    );
    owner.sent.push({
      to: headers["to"] ?? "",
      subject: headers["subject"] ?? "",
      body: rest.join("\r\n\r\n"),
    });
    return Response.json({
      id: `sent${owner.sent.length}`,
      threadId: `sent${owner.sent.length}`,
      labelIds: ["SENT"],
    });
  }
  return Response.json(
    { error: { code: 404, message: `No route for ${request.method} ${url}` } },
    { status: 404 },
  );
};

export const googleStandIn = (owner: Owner) =>
  HttpClient.make((request) =>
    Effect.sync(() => HttpClientResponse.fromWeb(request, answer(owner, request))),
  );

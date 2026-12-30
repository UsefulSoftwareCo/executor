import { Clock, Effect, Result } from "effect";
import { Gmail } from "../google.ts";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientRequest, HttpClientResponse, UrlParams } from "effect/http";

export interface StoredMessage {
  readonly id: string;
  readonly threadId: string;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
  labels: Array<string>;
}

export interface Mailbox {
  readonly token: string;
  readonly address: string;
  readonly messages: Array<StoredMessage>;
  readonly scopes?: ReadonlyArray<string>;
  readonly expiresAt?: number;
  watch?: { readonly topicName: string } | undefined;
}

const systemLabels = ["INBOX", "SENT", "UNREAD", "STARRED", "TRASH", "SPAM", "IMPORTANT"];

const matches = (message: StoredMessage, query: string) =>
  query
    .split(/\s+/u)
    .filter((term) => term.length > 0)
    .every((term) => {
      const [field, value] = term.includes(":") ? term.split(":", 2) : ["", term];
      const needle = (value ?? "").toLowerCase();
      if (field === "rfc822msgid")
        return (
          (message.headers?.["Message-ID"] ?? "").replace(/^<|>$/gu, "").toLowerCase() === needle
        );
      if (field === "from") return message.from.toLowerCase().includes(needle);
      if (field === "to") return message.to.toLowerCase().includes(needle);
      if (field === "subject") return message.subject.toLowerCase().includes(needle);
      if (field === "in" || field === "label") return message.labels.includes(needle.toUpperCase());
      if (field === "is") return message.labels.includes(needle.toUpperCase());
      return `${message.subject} ${message.body} ${message.from}`.toLowerCase().includes(needle);
    });

const resource = (message: StoredMessage, format: string) => ({
  id: message.id,
  threadId: message.threadId,
  labelIds: message.labels,
  snippet: message.body.slice(0, 100),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: message.from },
      { name: "To", value: message.to },
      { name: "Subject", value: message.subject },
      { name: "Date", value: "Thu, 26 Nov 2026 09:00:00 +0000" },
      ...Object.entries(message.headers ?? {}).map(([name, value]) => ({ name, value })),
    ],
    ...(format === "full" ? { body: { data: Base64Url.encode(message.body) } } : {}),
  },
});

const raw = (message: StoredMessage) =>
  Base64Url.encode(
    [
      `From: ${message.from}`,
      `To: ${message.to}`,
      `Subject: ${message.subject}`,
      ...Object.entries(message.headers ?? {}).map(([name, value]) => `${name}: ${value}`),
      "",
      message.body,
    ].join("\r\n"),
  );

const parseRaw = (raw: string) => {
  const text = Result.getOrElse(Base64Url.decodeString(raw), () => "");
  const [head = "", ...rest] = text.split("\r\n\r\n");
  const headers = Object.fromEntries(
    head.split("\r\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()];
    }),
  );
  return {
    to: headers["to"] ?? "",
    subject: headers["subject"] ?? "",
    body: rest.join("\r\n\r\n"),
    ...(headers["message-id"] === undefined
      ? {}
      : { headers: { "Message-ID": headers["message-id"] } }),
  };
};

const error = (status: number, message: string) =>
  Response.json({ error: { code: status, message } }, { status });

const declared = (Gmail.description.auth["oauth"] as { readonly scopes?: ReadonlyArray<string> })
  .scopes;

export const declaredScopes: ReadonlyArray<string> = declared ?? [];

const full = "https://mail.google.com/";
const scope = (name: string) => `https://www.googleapis.com/auth/gmail.${name}`;
const reading = [full, scope("modify"), scope("readonly")];

const needs = (method: string, path: string, format: string | null): ReadonlyArray<string> => {
  if (method === "POST" && path === "/messages/send")
    return [full, scope("modify"), scope("compose"), scope("send")];
  if (method === "POST" && /^\/messages\/[^/]+\/modify$/u.test(path))
    return [full, scope("modify")];
  if (method === "POST" && (path === "/watch" || path === "/stop"))
    return [...reading, scope("metadata")];
  if (method === "GET" && path === "/labels") return [...reading, scope("metadata")];
  if (method === "GET" && /^\/messages\/[^/]+$/u.test(path) && format === "metadata")
    return [...reading, scope("metadata")];
  return reading;
};

const refused = (status: 401 | 403, reason: string, message: string) =>
  Response.json(
    {
      error: {
        code: status,
        message,
        errors: [{ reason }],
        status: status === 401 ? "UNAUTHENTICATED" : "PERMISSION_DENIED",
      },
    },
    { status },
  );

const answer = (
  mailbox: Mailbox,
  request: HttpClientRequest.HttpClientRequest,
  body: unknown,
  now: number,
) => {
  if (request.headers["authorization"] !== `Bearer ${mailbox.token}`) {
    return error(401, "Request had invalid authentication credentials.");
  }
  if (mailbox.expiresAt !== undefined && now >= mailbox.expiresAt) {
    return refused(
      401,
      "authError",
      "Request had invalid authentication credentials. Expected OAuth 2 access token.",
    );
  }
  const granted = mailbox.scopes ?? declaredScopes;
  const asked = new URL(request.url);
  const formatAsked =
    asked.searchParams.get("format") ??
    (UrlParams.toRecord(request.urlParams)["format"] as string | undefined) ??
    null;
  const required = needs(
    request.method,
    asked.pathname.replace(/^\/gmail\/v1\/users\/me/u, ""),
    formatAsked,
  );
  if (!required.some((candidate) => granted.includes(candidate))) {
    return refused(
      403,
      "insufficientPermissions",
      "Request had insufficient authentication scopes.",
    );
  }
  const url = new URL(request.url);
  for (const [name, value] of Object.entries(UrlParams.toRecord(request.urlParams))) {
    url.searchParams.set(name, String(value));
  }
  const path = url.pathname.replace(/^\/gmail\/v1\/users\/me/u, "");
  const byId = (id: string) => mailbox.messages.find((message) => message.id === id);
  if (request.method === "GET" && path === "/messages") {
    const query = url.searchParams.get("q") ?? "";
    const label = url.searchParams.get("labelIds");
    const max = Number(url.searchParams.get("maxResults") ?? "100");
    const found = mailbox.messages
      .filter((message) => matches(message, query))
      .filter((message) => label === null || message.labels.includes(label))
      .slice(0, max);
    return Response.json({
      messages: found.map((message) => ({ id: message.id, threadId: message.threadId })),
      resultSizeEstimate: found.length,
    });
  }
  const one = /^\/messages\/([^/]+)$/u.exec(path);
  if (request.method === "GET" && one !== null && one[1] !== "send") {
    const message = byId(decodeURIComponent(one[1]!));
    if (message === undefined) return error(404, "Requested entity was not found.");
    const format = url.searchParams.get("format") ?? "full";
    return format === "raw"
      ? Response.json({ id: message.id, threadId: message.threadId, raw: raw(message) })
      : Response.json(resource(message, format));
  }
  const modify = /^\/messages\/([^/]+)\/modify$/u.exec(path);
  if (request.method === "POST" && modify !== null) {
    const message = byId(decodeURIComponent(modify[1]!));
    if (message === undefined) return error(404, "Requested entity was not found.");
    const change = body as { addLabelIds?: Array<string>; removeLabelIds?: Array<string> };
    message.labels = [...new Set([...message.labels, ...(change.addLabelIds ?? [])])].filter(
      (label) => !(change.removeLabelIds ?? []).includes(label),
    );
    return Response.json({ id: message.id, threadId: message.threadId, labelIds: message.labels });
  }
  if (request.method === "POST" && path === "/messages/send") {
    const parsed = parseRaw((body as { raw: string }).raw);
    const id = `sent-${mailbox.messages.length + 1}`;
    mailbox.messages.push({
      id,
      threadId: id,
      from: mailbox.address,
      ...parsed,
      labels: ["SENT"],
    });
    return Response.json({ id, threadId: id, labelIds: ["SENT"] });
  }
  if (request.method === "POST" && path === "/watch") {
    mailbox.watch = { topicName: (body as { topicName: string }).topicName };
    return Response.json({ historyId: "1", expiration: String(Date.now() + 7 * 86_400_000) });
  }
  if (request.method === "POST" && path === "/stop") {
    mailbox.watch = undefined;
    return new Response(null, { status: 204 });
  }
  if (request.method === "GET" && path === "/labels") {
    return Response.json({
      labels: systemLabels.map((id) => ({ id, name: id, type: "system" })),
    });
  }
  return error(404, `No route for ${request.method} ${url.pathname}`);
};

const requestBody = (request: HttpClientRequest.HttpClientRequest): unknown =>
  request.body._tag === "Uint8Array"
    ? JSON.parse(new TextDecoder().decode(request.body.body))
    : undefined;

export const gmailStandIn = (mailbox: Mailbox) =>
  HttpClient.make((request) =>
    Effect.map(Clock.currentTimeMillis, (now) =>
      HttpClientResponse.fromWeb(request, answer(mailbox, request, requestBody(request), now)),
    ),
  );

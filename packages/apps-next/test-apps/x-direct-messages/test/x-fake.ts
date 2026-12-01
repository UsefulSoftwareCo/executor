import { Clock, Effect, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Base64 } from "effect/encoding";

export interface FakeUser {
  readonly id: string;
  readonly username: string;
  readonly name: string;
  readonly token: string;
}

export interface FakeMedia {
  readonly mediaKey: string;
  readonly type: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly url: string;
}

export interface FakeEvent {
  readonly id: string;
  readonly conversationId: string;
  readonly senderId: string;
  readonly recipientId: string;
  readonly text: string;
  readonly createdAt: string;
  readonly mediaKeys: ReadonlyArray<string>;
}

export interface LedgerEntry {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly status: number;
  readonly user: string | null;
  readonly at: number;
}

export interface RateWindow {
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface FakeXOptions {
  readonly users: ReadonlyArray<FakeUser>;
  readonly appBearer: string;
  readonly clientSecret: string;
  readonly rateLimits?: Readonly<Record<string, RateWindow>>;
  readonly chunkSize?: number;
  readonly base?: string;
}

const defaultLimits: Readonly<Record<string, RateWindow>> = {
  getDirectMessagesEvents: { limit: 15, windowSeconds: 900 },
  createDirectMessagesByParticipantId: { limit: 15, windowSeconds: 900 },
};

const conversationOf = (a: string, b: string) =>
  [a, b].sort((x, y) => x.length - y.length || (x < y ? -1 : x > y ? 1 : 0)).join("-");

const tokenFor = (offset: number) => `p${offset.toString(32).padStart(15, "0")}`;
const offsetOf = (token: string) => Number.parseInt(token.slice(1), 32);

const hmac = (secret: string, message: string) =>
  Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  ).pipe(
    Effect.flatMap((key) =>
      Effect.promise(() => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message))),
    ),
    Effect.map((signature) => `sha256=${Base64.encode(new Uint8Array(signature))}`),
  );

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export const makeFakeX = (options: FakeXOptions) => {
  const users = new Map(options.users.map((user) => [user.token, user]));
  const events: Array<FakeEvent> = [];
  const media = new Map<string, FakeMedia>();
  const ledger: Array<LedgerEntry> = [];
  const webhooks: Array<{ id: string; url: string }> = [];
  const subscriptions = new Map<string, { eventType: string; userId: string; webhookId: string }>();
  const windows = new Map<string, { used: number; resetAt: number }>();
  const unavailable = new Set<string>();
  const challenge = { answered: true };
  const pageGate: { held: boolean; open: Promise<void>; waiting: number; arrived: number } = {
    held: false,
    open: Promise.resolve(),
    waiting: 0,
    arrived: 0,
  };
  const mediaGate: { after: number | null; open: Promise<void> } = {
    after: null,
    open: Promise.resolve(),
  };
  const limits = { ...defaultLimits, ...options.rateLimits };
  let nextId = 1_900_000_000_000_000_000n;
  const id = () => (nextId++).toString();

  const addMessage = (input: {
    readonly from: string;
    readonly to: string;
    readonly text: string;
    readonly createdAt: string;
    readonly media?: ReadonlyArray<{ readonly contentType: string; readonly bytes: Uint8Array }>;
  }) => {
    const eventId = id();
    const mediaKeys = (input.media ?? []).map((item) => {
      const mediaId = id();
      const video = item.contentType.startsWith("video/");
      const mediaKey = `${video ? "7" : "3"}_${mediaId}`;
      media.set(mediaKey, {
        mediaKey,
        type: video ? "video" : "photo",
        contentType: item.contentType,
        bytes: item.bytes,
        url: `${options.base ?? "https://api.x.com"}/2/dm_conversations/media/${eventId}/${mediaKey}/${mediaId}`,
      });
      return mediaKey;
    });
    const event: FakeEvent = {
      id: eventId,
      conversationId: conversationOf(input.from, input.to),
      senderId: input.from,
      recipientId: input.to,
      text: input.text,
      createdAt: input.createdAt,
      mediaKeys,
    };
    events.push(event);
    return event;
  };

  const visibleTo = (userId: string) =>
    events
      .filter((event) => event.senderId === userId || event.recipientId === userId)
      .toSorted((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

  const v2Event = (event: FakeEvent) => ({
    id: event.id,
    event_type: "MessageCreate",
    text: event.text,
    sender_id: event.senderId,
    dm_conversation_id: event.conversationId,
    created_at: event.createdAt,
    ...(event.mediaKeys.length === 0 ? {} : { attachments: { media_keys: event.mediaKeys } }),
  });

  const v2Media = (mediaKey: string, fields: ReadonlySet<string>) => {
    const item = media.get(mediaKey)!;
    const photo = item.type === "photo";
    return {
      media_key: item.mediaKey,
      type: item.type,
      ...(photo && fields.has("url") ? { url: item.url } : {}),
      ...(!photo && fields.has("preview_image_url") ? { preview_image_url: item.url } : {}),
      ...(!photo && fields.has("variants")
        ? { variants: [{ content_type: item.contentType, url: item.url }] }
        : {}),
    };
  };

  const limited = (route: string, user: FakeUser, now: number) => {
    const rule = limits[route];
    if (rule === undefined) return { headers: {}, refused: false };
    const key = `${route} ${user.id}`;
    const nowSeconds = Math.floor(now / 1000);
    const current = windows.get(key);
    const window =
      current === undefined || current.resetAt <= nowSeconds
        ? { used: 0, resetAt: nowSeconds + rule.windowSeconds }
        : current;
    const refused = window.used >= rule.limit;
    if (!refused) window.used += 1;
    windows.set(key, window);
    return {
      refused,
      headers: {
        "x-rate-limit-limit": String(rule.limit),
        "x-rate-limit-remaining": String(rule.limit - window.used),
        "x-rate-limit-reset": String(window.resetAt),
      },
    };
  };

  const tooMany = (headers: Record<string, string>) =>
    json({ errors: [{ code: 88, message: "Rate limit exceeded" }] }, 429, headers);

  const handle = (request: HttpClientRequest.HttpClientRequest, url: URL, now: number) =>
    Effect.gen(function* () {
      const bearer = (request.headers["authorization"] ?? "").replace(/^Bearer /u, "");
      const user = users.get(bearer);
      const isApp = bearer === options.appBearer;
      const path = url.pathname;
      const unauthorized = json(
        { title: "Unauthorized", type: "about:blank", status: 401, detail: "Unauthorized" },
        401,
      );
      if (unavailable.has(`${request.method} ${path}`))
        return {
          response: json(
            {
              title: "Service Unavailable",
              type: "about:blank",
              status: 503,
              detail: "Service Unavailable",
            },
            503,
          ),
          user: user?.id ?? (isApp ? "app" : null),
        };
      if (request.method === "GET" && path === "/2/oauth2/authorize") {
        const back = new URL(url.searchParams.get("redirect_uri") ?? "http://invalid");
        back.searchParams.set("code", `code-${options.users[0]!.id}`);
        const state = url.searchParams.get("state");
        if (state !== null) back.searchParams.set("state", state);
        return {
          response: new Response(null, { status: 302, headers: { location: back.href } }),
          user: null,
        };
      }
      if (request.method === "POST" && path === "/2/oauth2/token") {
        const first = options.users[0]!;
        return {
          response: json({
            token_type: "bearer",
            access_token: first.token,
            refresh_token: `refresh-${first.token}`,
            expires_in: 7200,
            scope: "dm.read dm.write tweet.read users.read offline.access",
          }),
          user: first.id,
        };
      }
      if (request.method === "GET" && path === "/2/users/me") {
        if (user === undefined) return { response: unauthorized, user: null };
        return {
          response: json({ data: { id: user.id, username: user.username, name: user.name } }),
          user: user.id,
        };
      }
      if (request.method === "GET" && path === "/2/dm_events") {
        if (user === undefined) return { response: unauthorized, user: null };
        const rate = limited("getDirectMessagesEvents", user, now);
        if (rate.refused) return { response: tooMany(rate.headers), user: user.id };
        const max = Math.min(100, Math.max(1, Number(url.searchParams.get("max_results") ?? 100)));
        const token = url.searchParams.get("pagination_token");
        const offset = token === null ? 0 : offsetOf(token);
        const all = visibleTo(user.id);
        const page = all.slice(offset, offset + max);
        const keys = page.flatMap((event) => event.mediaKeys);
        const body = {
          ...(page.length === 0 ? {} : { data: page.map(v2Event) }),
          ...(keys.length === 0
            ? {}
            : {
                includes: {
                  media: keys.map((key) =>
                    v2Media(key, new Set((url.searchParams.get("media.fields") ?? "").split(","))),
                  ),
                },
              }),
          meta: {
            result_count: page.length,
            ...(offset + max < all.length ? { next_token: tokenFor(offset + max) } : {}),
            ...(offset > 0 ? { previous_token: tokenFor(Math.max(0, offset - max)) } : {}),
          },
        };
        return { response: json(body, 200, rate.headers), user: user.id };
      }
      const sendMatch = /^\/2\/dm_conversations\/with\/([0-9]{1,19})\/messages$/u.exec(path);
      if (request.method === "POST" && sendMatch !== null) {
        if (user === undefined) return { response: unauthorized, user: null };
        const rate = limited("createDirectMessagesByParticipantId", user, now);
        if (rate.refused) return { response: tooMany(rate.headers), user: user.id };
        const body = request.body;
        const text =
          body._tag === "Uint8Array"
            ? (JSON.parse(new TextDecoder().decode(body.body)) as { text?: string }).text
            : undefined;
        if (text === undefined || text.length === 0)
          return { response: json({ title: "Invalid Request", status: 400 }, 400), user: user.id };
        const event = addMessage({
          from: user.id,
          to: sendMatch[1]!,
          text,
          createdAt: new Date(now).toISOString(),
        });
        return {
          response: json(
            { data: { dm_conversation_id: event.conversationId, dm_event_id: event.id } },
            201,
            rate.headers,
          ),
          user: user.id,
        };
      }
      const mediaMatch = /^\/2\/dm_conversations\/media\/([0-9]+)\/([0-9_]+)\/([^/]+)$/u.exec(path);
      if (request.method === "GET" && mediaMatch !== null) {
        if (user === undefined) return { response: unauthorized, user: null };
        const found = [...media.values()].find((item) =>
          new URL(item.url).pathname.endsWith(
            `/${mediaMatch[1]}/${mediaMatch[2]}/${mediaMatch[3]}`,
          ),
        );
        if (found === undefined)
          return { response: json({ title: "Not Found", status: 404 }, 404), user: user.id };
        const chunk = options.chunkSize ?? 64 * 1024;
        const gate = { ...mediaGate };
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull: (controller) =>
            (gate.after !== null && sent >= gate.after ? gate.open : Promise.resolve()).then(() => {
              if (sent >= found.bytes.length) return controller.close();
              controller.enqueue(found.bytes.slice(sent, sent + chunk));
              sent += chunk;
            }),
        });
        return {
          response: new Response(stream, {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "content-length": String(found.bytes.length),
            },
          }),
          user: user.id,
        };
      }
      if (path === "/2/webhooks") {
        if (!isApp) return { response: unauthorized, user: null };
        if (request.method === "GET")
          return {
            response: json({
              data: webhooks.map((hook) => ({
                ...hook,
                valid: true,
                created_at: new Date(now).toISOString(),
              })),
            }),
            user: "app",
          };
        const body = request.body;
        const target =
          body._tag === "Uint8Array"
            ? (JSON.parse(new TextDecoder().decode(body.body)) as { url?: string }).url
            : undefined;
        if (target === undefined)
          return { response: json({ title: "Invalid Request", status: 400 }, 400), user: "app" };
        if (!target.startsWith("https://"))
          return {
            response: json(
              {
                errors: [{ message: "UrlValidationFailed", detail: "The url must use https." }],
                title: "Invalid Request",
                detail: "One or more parameters to your request was invalid.",
                type: "https://api.twitter.com/2/problems/invalid-request",
              },
              400,
            ),
            user: "app",
          };
        if (!challenge.answered)
          return {
            response: json(
              {
                errors: [
                  { message: "CrcValidationFailed", detail: "Non-2xx response to the CRC." },
                ],
                title: "Invalid Request",
                detail: "One or more parameters to your request was invalid.",
                type: "https://api.twitter.com/2/problems/invalid-request",
              },
              400,
            ),
            user: "app",
          };
        const hook = { id: id(), url: target };
        webhooks.push(hook);
        return {
          response: json({
            data: { ...hook, valid: true, created_at: new Date(now).toISOString() },
          }),
          user: "app",
        };
      }
      if (request.method === "POST" && path === "/2/activity/subscriptions") {
        if (user === undefined) return { response: unauthorized, user: null };
        const body = request.body;
        const input =
          body._tag === "Uint8Array"
            ? (JSON.parse(new TextDecoder().decode(body.body)) as {
                event_type: string;
                filter: { user_id: string };
                webhook_id: string;
                tag?: string;
              })
            : undefined;
        if (input === undefined || input.filter.user_id !== user.id)
          return { response: json({ title: "Forbidden", status: 403 }, 403), user: user.id };
        const subscriptionId = id();
        subscriptions.set(subscriptionId, {
          eventType: input.event_type,
          userId: user.id,
          webhookId: input.webhook_id,
        });
        const at = new Date(now).toISOString();
        return {
          response: json({
            data: {
              subscription: {
                subscription_id: subscriptionId,
                event_type: input.event_type,
                filter: input.filter,
                webhook_id: input.webhook_id,
                tag: input.tag,
                created_at: at,
                updated_at: at,
              },
            },
          }),
          user: user.id,
        };
      }
      const unsubscribeMatch = /^\/2\/activity\/subscriptions\/([0-9]+)$/u.exec(path);
      if (request.method === "DELETE" && unsubscribeMatch !== null) {
        if (user === undefined && !isApp) return { response: unauthorized, user: null };
        const removed = subscriptions.delete(unsubscribeMatch[1]!);
        return {
          response: removed
            ? json({ data: { deleted: true } })
            : json({ title: "Not Found", status: 404 }, 404),
          user: user?.id ?? "app",
        };
      }
      return { response: json({ title: "Not Found", status: 404 }, 404), user: user?.id ?? null };
    });

  const heldPage = (url: URL) =>
    pageGate.held && url.pathname === "/2/dm_events"
      ? Effect.sync(() => {
          pageGate.arrived++;
          pageGate.waiting++;
        }).pipe(
          Effect.andThen(Effect.promise(() => pageGate.open)),
          Effect.ensuring(Effect.sync(() => pageGate.waiting--)),
        )
      : Effect.void;

  const respond = (request: HttpClientRequest.HttpClientRequest, url: URL) =>
    Effect.gen(function* () {
      yield* heldPage(url);
      const now = yield* Clock.currentTimeMillis;
      const { response, user } = yield* handle(request, url, now);
      ledger.push({
        method: request.method,
        path: url.pathname,
        query: url.search,
        status: response.status,
        user,
        at: now,
      });
      return response;
    });

  const client = HttpClient.make((request, url) =>
    Effect.map(respond(request, url), (response) => HttpClientResponse.fromWeb(request, response)),
  );

  const serve = (request: Request) =>
    Effect.gen(function* () {
      const url = new URL(request.url);
      const body = new Uint8Array(yield* Effect.promise(() => request.arrayBuffer()));
      const headers = Object.fromEntries(request.headers.entries());
      const outgoing = HttpClientRequest.make(request.method as "GET")(url).pipe(
        HttpClientRequest.setHeaders(headers),
        (built) =>
          body.length === 0
            ? built
            : HttpClientRequest.bodyUint8Array(
                built,
                body,
                headers["content-type"] ?? "application/octet-stream",
              ),
      );
      return yield* respond(outgoing, url);
    });

  const delivery = (event: FakeEvent, forUser: string) =>
    Effect.gen(function* () {
      const user = options.users.find((candidate) => candidate.id === forUser)!;
      const sender = options.users.find((candidate) => candidate.id === event.senderId);
      const body = JSON.stringify({
        data: {
          event_type: event.senderId === forUser ? "dm.sent" : "dm.received",
          event_uuid: id(),
          created_at: event.createdAt,
          filter: { user_id: forUser },
          tag: `x-direct-messages:${forUser}`,
          payload: {
            direct_message_events: [
              {
                type: "message_create",
                id: event.id,
                created_timestamp: String(Date.parse(event.createdAt)),
                message_create: {
                  target: { recipient_id: event.recipientId },
                  sender_id: event.senderId,
                  message_data: {
                    text: event.text,
                    entities: { hashtags: [], symbols: [], user_mentions: [], urls: [] },
                    ...(event.mediaKeys.length === 0
                      ? {}
                      : {
                          attachment: {
                            type: "media",
                            media: {
                              id: event.mediaKeys[0]!.split("_")[1],
                              id_str: event.mediaKeys[0]!.split("_")[1],
                              url: media.get(event.mediaKeys[0]!)!.url,
                              media_url_https: media.get(event.mediaKeys[0]!)!.url,
                              type: media.get(event.mediaKeys[0]!)!.type,
                            },
                          },
                        }),
                  },
                },
              },
            ],
            users: Object.fromEntries(
              [user, sender]
                .filter((entry) => entry !== undefined)
                .map((entry) => [
                  entry.id,
                  { data: { id: entry.id, username: entry.username, name: entry.name } },
                ]),
            ),
          },
        },
      });
      return {
        body,
        headers: {
          "content-type": "application/json",
          "x-twitter-webhooks-signature-oauth2": yield* hmac(options.clientSecret, body),
        },
      };
    });

  const crcResponse = (crcToken: string) => hmac(options.clientSecret, crcToken);

  return {
    client,
    serve,
    ledger,
    events,
    media,
    webhooks,
    subscriptions,
    unavailable,
    challenge,
    holdPages: () => {
      let release = () => {};
      pageGate.held = true;
      pageGate.arrived = 0;
      pageGate.open = new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        arrived: () => pageGate.arrived,
        waiting: () => pageGate.waiting,
        release: () => {
          pageGate.held = false;
          release();
        },
      };
    },
    holdMediaAfter: (bytes: number) => {
      let release = () => {};
      mediaGate.after = bytes;
      mediaGate.open = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        mediaGate.after = null;
        release();
      };
    },
    addMessage,
    delivery,
    crcResponse,
    reads: (path: string) =>
      ledger.filter((entry) => entry.method === "GET" && entry.path.startsWith(path)).length,
    clearLedger: () => {
      ledger.length = 0;
    },
  };
};

export type FakeX = ReturnType<typeof makeFakeX>;

export const bytesOf = (size: number, seed: number) => {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = (index * 31 + seed) % 251;
  return bytes;
};

export const drain = (stream: ReadableStream<Uint8Array>) =>
  Stream.fromReadableStream({ evaluate: () => stream, onError: (error) => error }).pipe(
    Stream.runCollect,
  );

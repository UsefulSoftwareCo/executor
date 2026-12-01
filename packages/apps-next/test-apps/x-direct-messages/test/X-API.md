# What this app expects from X

The fake in `x-fake.ts` answers as this file says. Everything below was taken
from docs.x.com on 2026-11-26 and checked against the X emulator's
`x-direct-messages` branch (`0749fe1`), except the lines marked **assumed**,
which neither showed.

## Auth

- Members link X with OAuth 2.0 Authorization Code and PKCE. Scopes:
  `dm.read dm.write tweet.read users.read offline.access`. DM routes refuse an
  app-only token.
- An admin links the app's **Bearer Token** (app-only) as the `xApp` account.
  It is used only for `/2/webhooks`.
- `GET /2/users/me` → `{ data: { id, username, name } }`. The provider's
  `check` reads it: `data.id` is the account's external id.

## Reading direct messages

`GET /2/dm_events` with `max_results=100`, `event_types=MessageCreate`,
`dm_event.fields=id,event_type,text,sender_id,dm_conversation_id,created_at,attachments`,
`expansions=attachments.media_keys`, `media.fields=media_key,type,url,preview_image_url,variants`,
and `pagination_token` after the first page.

```json
{
  "data": [
    {
      "id": "…",
      "event_type": "MessageCreate",
      "text": "…",
      "sender_id": "…",
      "dm_conversation_id": "1001-2002",
      "created_at": "2026-11-01T12:00:00.000Z",
      "attachments": { "media_keys": ["3_…"] }
    }
  ],
  "includes": {
    "media": [
      {
        "media_key": "3_…",
        "type": "photo",
        "url": "<base>/2/dm_conversations/media/{dm_id}/{media_key}/{media_id}"
      },
      {
        "media_key": "7_…",
        "type": "video",
        "preview_image_url": "…",
        "variants": [{ "content_type": "video/mp4", "url": "<base>/2/dm_conversations/media/…" }]
      }
    ]
  },
  "meta": { "result_count": 1, "next_token": "…" }
}
```

- Newest first. `next_token` is absent on the last page. Tokens are at least
  16 characters (base32hex in the docs).
- A one-to-one conversation id is the two user ids joined by `-`, the smaller
  first.
- Fields come back only when asked for in `media.fields`. A photo has `url`; a
  video or GIF has no `url` and is downloaded from its `variants` (the highest
  `bit_rate`). Media keys are `3_` (photo), `7_` (video) or `16_` (GIF)
  followed by the media id.

## Sending

`POST /2/dm_conversations/with/{participant_id}/messages`, body `{ "text": "…" }`
→ **201** `{ "data": { "dm_conversation_id": "…", "dm_event_id": "…" } }`.

## Media

`GET /2/dm_conversations/media/{a}/{b}/{c}` with the member's OAuth 2.0 token
(`dm.read`), where `a`, `b` and `c` are the last three path segments of the
media's `url` or variant `url`. The emulator's `url` is that route itself
(`{dm_id}/{media_key}/{media_id}`). Real X gives a
`ton.twitter.com/1.1/ton/data/dm/{dm_id}/{media_id}/{resource_id}` address
instead; the app maps either onto the v2 route the same way. The body streams
as `application/octet-stream`, so the app keeps a variant's `content_type`
when it has one. (Forum reports say real X often refuses this endpoint under
OAuth 2.0, and that `ton.twitter.com` takes OAuth 1.0a only.)

## Rate limits

Every limited response carries `x-rate-limit-limit`, `x-rate-limit-remaining`
and `x-rate-limit-reset` (Unix seconds, not a countdown). Over the limit:
**429** `{"errors":[{"code":88,"message":"Rate limit exceeded"}]}` with the same
headers. Each limit is per user, per endpoint, per window. X's own numbers are
15 per 15 minutes for each DM read and send endpoint, plus 1,440 a day per
user and 1,440 a day per app for sends. The emulator names each limit by its
operation id (`getDirectMessagesEvents`,
`createDirectMessagesByParticipantId`), and the backfill scenario must set the
read limit per instance (e.g. 3 per 5 seconds) through the seed's
`rate_limits` or `POST /_emulate/x/rate-limits`.

## Webhooks (X Activity API)

- `POST /2/webhooks` `{ "url": "…" }` with the app's Bearer Token →
  `{ "data": { "id", "url", "valid": true, "created_at" } }`. `GET /2/webhooks`
  lists `data: [{ id, url, valid, created_at }]`. Creating a webhook sends X's
  challenge to the URL first.
- Challenge: `GET <url>?crc_token=T`. The answer is
  `{ "response_token": "sha256=" + base64(HMAC-SHA256(client secret, T)) }`,
  keyed by the **OAuth 2.0 client secret**.
- `POST /2/activity/subscriptions` with the member's token, body
  `{ "event_type": "dm.received" | "dm.sent", "filter": { "user_id": "…" }, "webhook_id": "…", "tag": "…" }`
  → `{ "data": { "subscription": { "subscription_id", "event_type", "filter", "webhook_id", "tag", "created_at", "updated_at" } } }`.
- `DELETE /2/activity/subscriptions/{subscription_id}` → `{ "data": { "deleted": true } }`.
  A subscription for a user needs that user's authorisation with `dm.read`.
- Delivery: `POST <url>` with header
  `X-Twitter-Webhooks-Signature-OAuth2: sha256=base64(HMAC-SHA256(client secret, raw body))`.
  The body:

```json
{ "data": { "event_type": "dm.received", "event_uuid": "…", "created_at": "…",
            "filter": { "user_id": "1001" }, "tag": "…",
            "payload": { "direct_message_events": [{
                "type": "message_create", "id": "…", "created_timestamp": "1764590400000",
                "message_create": { "target": { "recipient_id": "1001" }, "sender_id": "2002",
                                    "message_data": { "text": "…", "entities": { … },
                                                      "attachment": { "type": "media", "media": { "id_str": "…", "media_url_https": "…", "type": "photo" } } } } }],
                         "users": { "1001": { "data": { "id", "username", "name" } } } } } }
```

- **Assumed (by the emulator as well):** `message_data.attachment` follows the
  v1.1 DM event shape, `{ type: "media", media: { id, id_str, url,
media_url_https, type } }`; the XAA sample payloads show no attachment. The
  app derives the media key from `type` and `id_str`.

## What the scenario plays where X cannot reach the app

On local and self-host the emulator cannot reach Executor, so the scenario:

- sets `webhook_crc_delivery: "control"` in the seed, so creating the webhook
  makes no outbound request; reads the held challenge from
  `GET /_emulate/x/webhooks/:id/challenge`, sends it to the app's
  `/webhooks/x?crc_token=…`, and reports the app's answer with
  `POST /_emulate/x/webhooks/:id/challenge`;
- makes a message arrive with `POST /_emulate/x/dm/arrive`, takes the exact
  signed delivery from `POST /_emulate/x/dm/preview-delivery`, and posts those
  bytes to the app.

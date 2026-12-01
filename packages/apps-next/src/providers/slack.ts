import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import * as Provider from "../Provider.ts";

const AuthTest = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  team_id: Schema.optional(Schema.String),
  user: Schema.optional(Schema.String),
  team: Schema.optional(Schema.String),
});
const refusedToken = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "account_inactive",
  "token_expired",
]);

/** Slack: the same definition as today's catalog, so its id is `prv_332097ba3d781b4a83f9ac4aee1c7c27d64f40c47190ed8d6dd94df731e56a5f`. */
export const Slack = Provider.make({
  name: "Slack",
  auth: {
    token: {
      type: "secrets",
      label: "Bot or user token (xoxb-/xoxp-)",
      fields: {
        type: "object",
        properties: {
          token: {
            type: "string",
            minLength: 1,
          },
        },
        required: ["token"],
        additionalProperties: true,
        $defs: {},
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
    },
    oauth: {
      type: "oauth2",
      scopeSeparator: ",",
      tokenEndpointAuthMethod: "client_secret_post",
      authorizationUrl: "https://slack.com/oauth/v2/authorize",
      tokenUrl: "https://slack.com/api/oauth.v2.access",
      scopes: [
        "channels:read",
        "channels:history",
        "channels:join",
        "channels:manage",
        "groups:read",
        "groups:history",
        "im:read",
        "im:history",
        "im:write",
        "mpim:read",
        "mpim:history",
        "chat:write",
        "reactions:read",
        "reactions:write",
        "pins:read",
        "pins:write",
        "files:read",
        "files:write",
        "users:read",
        "users:read.email",
        "users.profile:read",
        "usergroups:read",
        "team:read",
        "emoji:read",
        "bookmarks:read",
        "bookmarks:write",
        "reminders:read",
        "reminders:write",
        "canvases:read",
        "canvases:write",
      ],
      response: {
        type: "object",
        properties: {
          access_token: {
            type: "string",
          },
        },
        required: ["access_token"],
        additionalProperties: true,
        $defs: {},
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
    },
  } as const,
  hosts: ["slack.com"],
  check: (account) =>
    account.http.get("https://slack.com/api/auth.test").pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthTest)),
      Effect.flatMap((answer) =>
        answer.ok
          ? Effect.succeed({
              externalId: answer.team_id,
              username: answer.user,
              displayName: answer.team,
            })
          : Provider.fail(
              refusedToken.has(answer.error ?? "")
                ? "unauthorized"
                : answer.error === "ratelimited"
                  ? "rate_limited"
                  : "rejected",
              `Slack refused the token: ${answer.error ?? "no reason given"}.`,
            ),
      ),
    ),
});

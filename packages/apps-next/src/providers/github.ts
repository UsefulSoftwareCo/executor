import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import * as Provider from "../Provider.ts";

const GitHubUser = Schema.Struct({
  id: Schema.Number,
  login: Schema.String,
  avatar_url: Schema.optional(Schema.String),
  html_url: Schema.optional(Schema.String),
});

/** GitHub: the same definition as today's catalog, so its id is `prv_acf5b11676e3d9560deddc4fbb0508bbc81f6873be4bf8b1b55d89327e238635`. */
export const GitHub = Provider.make({
  name: "GitHub",
  auth: {
    oauth: {
      type: "oauth2",
      tokenEndpointAuthMethod: "client_secret_post",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      scopes: [],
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
    token: {
      type: "secrets",
      label: "Personal access token",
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
  } as const,
  hosts: ["api.github.com", "api.githubcopilot.com"],
  check: (account) =>
    account.http.get("https://api.github.com/user").pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(GitHubUser)),
      Effect.map((user) => ({
        externalId: String(user.id),
        username: user.login,
        avatarUrl: user.avatar_url,
        profileUrl: user.html_url,
      })),
    ),
});

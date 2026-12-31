import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";
import type { Account } from "../Accounts.ts";
import * as Provider from "../Provider.ts";

/** OpenAI: the same definition as today's catalog, so its id is `prv_172d105ccd003723b202b2200320286309c76897936f1413eda3e55b089ef869`. */
export const OpenAI = Provider.make({
  name: "OpenAI",
  auth: {
    apiKey: {
      type: "secrets",
      label: "API key",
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
    adminKey: {
      type: "secrets",
      label: "Admin API key",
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
  hosts: ["api.openai.com"],
  check: (account) =>
    account.http
      .get("https://api.openai.com/v1/models")
      .pipe(Effect.flatMap(Provider.checkStatus), Effect.as({})),
});

/**
 * The HTTP client Effect's own `OpenAiClient` builds on, signed in as this
 * account: the token goes on every request and a rejected one is reported and
 * retried once, without your code reading the token.
 *
 * ```ts
 * const model = OpenAiLanguageModel.layer({ model: "gpt-5-mini" }).pipe(
 *   Layer.provide(OpenAiClient.layer({})),
 *   Layer.provide(signedIn(yield* accounts.app.openai))
 * )
 * ```
 */
export const signedIn = (account: Account): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(HttpClient.HttpClient, account.http as unknown as HttpClient.HttpClient);

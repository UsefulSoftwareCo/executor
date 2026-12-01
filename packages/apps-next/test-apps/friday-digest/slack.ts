import { Effect, Schema } from "effect";
import { HttpBody, HttpClientResponse } from "effect/http";
import { accounts, settings } from "./config.ts";

const Posted = Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) });

export class SlackRefused extends Schema.TaggedError<SlackRefused>()("SlackRefused", {
  error: Schema.String,
}) {}

export const post = (text: string) =>
  Effect.gen(function* () {
    const slack = yield* accounts.app.slack;
    const api = yield* settings.SLACK_API_URL;
    const channel = yield* settings.SLACK_CHANNEL;
    const answer = yield* slack.http
      .post(`${api}/chat.postMessage`, { body: HttpBody.jsonUnsafe({ channel, text }) })
      .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Posted)));
    if (!answer.ok) return yield* new SlackRefused({ error: answer.error ?? "unknown" });
  });

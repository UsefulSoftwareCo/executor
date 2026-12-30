import { Session } from "apps";
import { Effect, Schema, Stream } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { send } from "./rotation.ts";
import { upstream } from "./upstream.ts";

const Completion = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({ message: Schema.Struct({ content: Schema.NullOr(Schema.String) }) }),
  ),
});

export const AskModel = Tool.make("ask_model", {
  description:
    "Ask the organisation's model one question, through whichever of the app's keys is not rate limited.",
  parameters: Schema.Struct({ prompt: Schema.String, model: Schema.optionalKey(Schema.String) }),
  success: Schema.Struct({ answer: Schema.String, key: Schema.String }),
  failure: Session.NoSession,
  dependencies: [HttpClient.HttpClient, KeyValueStore.KeyValueStore],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.OpenWorld, true);

export const ModelTools = Toolkit.make(AskModel);

export const ModelToolsLive = ModelTools.toLayer({
  ask_model: ({ prompt, model }) =>
    Effect.gen(function* () {
      yield* Session.current;
      const body = new TextEncoder().encode(
        JSON.stringify({
          model: model ?? "gpt-5-mini",
          messages: [{ role: "user", content: prompt }],
        }),
      );
      const { response, key } = yield* send(
        "/v1/chat/completions",
        {
          contentType: "application/json",
          size: body.length,
          body: Stream.make(body),
          accept: undefined,
        },
        upstream,
      ).pipe(Effect.orDie);
      const completion = yield* response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Completion)),
        Effect.orDie,
      );
      return { answer: completion.choices[0]?.message.content ?? "", key };
    }),
});

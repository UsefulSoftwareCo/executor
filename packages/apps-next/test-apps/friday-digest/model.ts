import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai";
import { signedIn } from "apps/providers/openai";
import { Effect, Layer } from "effect";
import { LanguageModel } from "effect/ai";
import { accounts, settings } from "./config.ts";

export const ModelLive = Layer.unwrap(
  Effect.gen(function* () {
    const account = yield* accounts.app.openai;
    const apiUrl = yield* settings.OPENAI_API_URL;
    return OpenAiLanguageModel.layer({ model: "gpt-5-mini" }).pipe(
      Layer.provide(OpenAiClient.layer({ apiUrl })),
      Layer.provide(signedIn(account)),
    );
  }),
);

export const summarise = (shipped: ReadonlyArray<{ title: string; body: string }>) =>
  shipped.length === 0
    ? Effect.succeed("Nothing merged this week.")
    : Effect.map(
        LanguageModel.generateText({
          prompt: `Summarise what shipped this week in one line: ${shipped
            .map((item) => `${item.title}. ${item.body.trim()}`)
            .join(" | ")}`,
        }),
        (response) => response.text,
      );

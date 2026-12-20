import { Effect, FileSystem, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { PreviewFailed } from "../../contracts/preview.ts";

const ClaudeSettings = Schema.Struct({
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  model: Schema.optional(Schema.String),
});

export interface ModelAccess {
  readonly source: string;
  readonly baseUrl: string;
  readonly token: Redacted.Redacted<string>;
  readonly claudeModel: string | undefined;
}

export const readModelAccess = (settingsFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const failed = (detail: string) => new PreviewFailed({ step: "model access", detail });
    const text = yield* fs
      .readFileString(settingsFile)
      .pipe(Effect.mapError(() => failed(`cannot read ${settingsFile}`)));
    const settings = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ClaudeSettings))(
      text,
    ).pipe(Effect.mapError(() => failed(`${settingsFile} is not a Claude settings file`)));
    const env = settings.env ?? {};
    const baseUrl = env.ANTHROPIC_BASE_URL;
    const token = env.ANTHROPIC_AUTH_TOKEN ?? env.ANTHROPIC_API_KEY;
    if (baseUrl === undefined || token === undefined) return Option.none<ModelAccess>();
    return Option.some({
      source: settingsFile,
      baseUrl: baseUrl.replace(/\/+$/u, ""),
      token: Redacted.make(token),
      claudeModel: settings.model,
    } satisfies ModelAccess);
  });

export const probeModelAccess = (access: ModelAccess) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const started = Date.now();
    const response = yield* http
      .execute(
        HttpClientRequest.get(`${access.baseUrl}/v1/models`).pipe(
          HttpClientRequest.setHeaders({
            "x-api-key": Redacted.value(access.token),
            "anthropic-version": "2023-06-01",
          }),
        ),
      )
      .pipe(Effect.timeout("10 seconds"));
    return { status: response.status, milliseconds: Date.now() - started };
  });

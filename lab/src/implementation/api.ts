import { Effect, FileSystem, Option, Path, Redacted, Ref, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import {
  type ApiCredential,
  type ApiDriver,
  type ApiHost,
  type ApiMethod,
  type ApiRequestOptions,
  type ApiResponse,
  evidenceFiles,
  JourneyStepFailed,
  journeyDefaults,
} from "../contracts/journey.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";
import {
  type ApiExchange,
  type ApiSecret,
  exchangeLines,
  recordedExchange,
} from "./api-transcript.ts";
import type { HttpExchange } from "./http-recorder.ts";
import type { Normaliser } from "./normalise.ts";

export const apiEvidenceFiles = { exchanges: "http.json" } as const;

const failed = (step: string, detail: string) =>
  new JourneyStepFailed({ surface: "api", step, detail });

export const openApi = (options: {
  readonly host: ApiHost;
  readonly url: string;
  readonly base: string;
  readonly credential: ApiCredential;
  readonly secrets: ReadonlyArray<ApiCredential>;
  readonly directory: string;
  readonly normaliser: () => Normaliser;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const client = yield* HttpClient.HttpClient;
    const lines = yield* Ref.make<ReadonlyArray<string>>([]);
    const exchanges = yield* Ref.make<ReadonlyArray<HttpExchange>>([]);
    const known = yield* Ref.make<ReadonlyArray<ApiCredential>>([
      options.credential,
      ...options.secrets,
    ]);
    const secrets = Ref.get(known).pipe(
      Effect.map((all): ReadonlyArray<ApiSecret> =>
        all.map((entry) => ({ value: Redacted.value(entry.value), label: entry.label })),
      ),
    );
    const transcript = Ref.get(lines).pipe(Effect.map((all) => `${all.join("\n")}\n`));
    yield* fs.makeDirectory(options.directory, { recursive: true }).pipe(Effect.orDie);
    yield* Effect.addFinalizer(() =>
      Effect.all([transcript, Ref.get(exchanges)]).pipe(
        Effect.flatMap(([text, all]) =>
          Effect.all([
            fs.writeFileString(path.join(options.directory, evidenceFiles.transcript), text),
            fs.writeFileString(
              path.join(options.directory, apiEvidenceFiles.exchanges),
              `${JSON.stringify(all, null, 2)}\n`,
            ),
          ]),
        ),
        Effect.ignore,
      ),
    );

    const request = (method: ApiMethod, target: string, requestOptions: ApiRequestOptions = {}) =>
      Effect.gen(function* () {
        const chosen = requestOptions.credential ?? "journey";
        const credential = chosen === "journey" ? options.credential : chosen;
        if (credential !== "none" && credential !== options.credential)
          yield* Ref.update(known, (all) =>
            all.some((entry) => Redacted.value(entry.value) === Redacted.value(credential.value))
              ? all
              : [...all, credential],
          );
        const hidden = yield* secrets;
        const step = `${method} ${target}`;
        const requestText =
          requestOptions.text ??
          (requestOptions.body === undefined ? undefined : JSON.stringify(requestOptions.body));
        const headers: Record<string, string> = {
          ...(requestText === undefined ? {} : { "content-type": "application/json" }),
          ...requestOptions.headers,
          ...(credential === "none"
            ? {}
            : credential.scheme === "cookie"
              ? { cookie: Redacted.value(credential.value) }
              : { authorization: `Bearer ${Redacted.value(credential.value)}` }),
        };
        const base = HttpClientRequest.make(method)(`${options.url}${target}`).pipe(
          HttpClientRequest.setHeaders(headers),
        );
        const sent =
          requestText === undefined
            ? base
            : HttpClientRequest.bodyText(base, requestText, "application/json");
        const answered = yield* client.execute(sent).pipe(
          Effect.flatMap((response) =>
            response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
          ),
          Effect.scoped,
          Effect.mapError((error) => failed(step, error.message)),
          Effect.timeoutOrElse({
            duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
            orElse: () =>
              Effect.fail(
                failed(step, `no answer within ${scaledText(journeyDefaults.stepWithinSeconds)}`),
              ),
          }),
        );
        const exchange: ApiExchange = {
          method,
          path: target,
          credential:
            credential === "none"
              ? undefined
              : { label: credential.label, scheme: credential.scheme ?? "bearer" },
          headers: requestOptions.headers ?? {},
          requestText,
          status: answered.status,
          responseText: answered.text,
        };
        const normaliser = options.normaliser();
        yield* Ref.update(lines, (all) => [
          ...all,
          ...exchangeLines(exchange, requestOptions, normaliser, hidden),
        ]);
        yield* Ref.update(exchanges, (all) => [
          ...all,
          recordedExchange(exchange, requestOptions, normaliser, hidden),
        ]);
        const body = Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(answered.text),
        );
        return {
          request: step,
          status: answered.status,
          text: answered.text,
          body,
        } satisfies ApiResponse;
      });

    return {
      host: options.host,
      url: options.url,
      base: options.base,
      request,
      transcript,
    } satisfies ApiDriver;
  });

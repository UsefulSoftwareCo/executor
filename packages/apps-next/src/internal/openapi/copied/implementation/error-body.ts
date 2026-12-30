import { Effect, Schema, Stream } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { defaultOpenapiErrorLimits } from "../contracts/api-response-error.ts";
import { bodyStatedError } from "./upstream-error.ts";

/** A refused request's JSON body, or nothing past the size and time bounds or in another format. */
export const errorBody = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    if (
      !/^application\/(?:[\w.-]+\+)?json$/i.test(
        response.headers["content-type"]?.split(";")[0]?.trim() ?? "",
      )
    )
      return undefined;
    const length = response.headers["content-length"];
    if (length !== undefined && Number(length) > defaultOpenapiErrorLimits.maxBodyBytes)
      return undefined;
    return yield* response.stream.pipe(
      Stream.mapError(() => "unreadable" as const),
      Stream.limitBytes(defaultOpenapiErrorLimits.maxBodyBytes, () =>
        Stream.fail("unreadable" as const),
      ),
      Stream.decodeText,
      Stream.mkString,
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))),
      Effect.timeout(defaultOpenapiErrorLimits.readTimeoutMs),
    );
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));

/** The error a fetch response's JSON body states, read from a copy that is then released. */
export const responseStatedError = (response: Response) =>
  Effect.gen(function* () {
    if (response.bodyUsed || response.body === null || response.body.locked) return undefined;
    const json = yield* errorBody(
      HttpClientResponse.fromWeb(HttpClientRequest.get("https://app.invalid"), response.clone()),
    );
    return json === undefined ? undefined : bodyStatedError(json);
  });

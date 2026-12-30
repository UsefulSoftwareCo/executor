/** Effect-native decoding; fetch adaptation happens at the author boundary. */
import { Effect, type Schema } from "effect";
import { type JsonResponse, ResponseDecodeError, ResponseStatusError } from "../contracts/http.ts";
import { parse } from "./schema.ts";

/** Reject an unsuccessful status with at most the message a 4xx states, or parse the body. */
export const decodeJson = <T>(
  response: JsonResponse,
  schema: Schema.Decoder<T>,
): Effect.Effect<T, ResponseStatusError | ResponseDecodeError> =>
  Effect.gen(function* () {
    if (response.status < 200 || response.status >= 300) {
      const stated = response.stated === undefined ? undefined : yield* response.stated();
      return yield* new ResponseStatusError({
        status: response.status,
        ...(stated === undefined ? {} : { stated }),
      });
    }
    const body = yield* response.json();
    return yield* parse(schema, body).pipe(Effect.mapError(() => new ResponseDecodeError()));
  });

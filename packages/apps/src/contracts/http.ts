/** Native HTTP decoding contract. The public boundary adapts fetch Responses. */
import { type Effect, Schema } from "effect";
import { StatedError } from "./failure.ts";

/** The response capability needed by the decoder, already adapted into Effect. */
export interface JsonResponse {
  readonly status: number;
  readonly json: () => Effect.Effect<unknown, ResponseDecodeError>;
  /** The error a 4xx answer's JSON body states, read without consuming the response. */
  readonly stated?: () => Effect.Effect<StatedError | undefined>;
}

/**
 * A non-2xx response. Carries the status and, for a 4xx, the message its JSON body stated, never
 * the rest of the body. The stated message can repeat a credential, so it is left out of `message`;
 * Executor adds it to the failure a caller reads once account secrets are replaced.
 */
export class ResponseStatusError extends Schema.TaggedError<ResponseStatusError>()(
  "ResponseStatusError",
  { status: Schema.Number, stated: Schema.optionalKey(StatedError) },
) {
  override get message() {
    return `Request failed with status ${this.status}`;
  }
}

/** Invalid JSON or a schema mismatch. Never includes the response body. */
export class ResponseDecodeError extends Schema.TaggedError<ResponseDecodeError>()(
  "ResponseDecodeError",
  {},
) {
  override get message() {
    return "Response body did not match the expected schema";
  }
}

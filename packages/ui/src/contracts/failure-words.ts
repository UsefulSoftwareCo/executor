import { Result, Schema } from "effect";

export const failureWords = <Words, Failure>(
  words: Schema.ConstraintDecoder<Words>,
  failure: Failure,
  pick: (failure: Failure) => Words,
  general: () => Words,
): Words =>
  Result.try(() => pick(failure)).pipe(
    Result.flatMap(Schema.decodeUnknownResult(words)),
    Result.getOrElse(general),
  );

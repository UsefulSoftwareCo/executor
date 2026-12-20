const NewFormat = Symbol.for("@executor-js/sdk/NewFormatFailure");

export const newFormatFailure = <Failure>(failure: Failure): Failure => {
  if (
    typeof failure === "object" &&
    failure !== null &&
    Object.isExtensible(failure) &&
    !(NewFormat in failure)
  )
    Object.defineProperty(failure, NewFormat, { value: true });
  return failure;
};

export const isNewFormatFailure = (failure: unknown): boolean =>
  typeof failure === "object" && failure !== null && NewFormat in failure;
